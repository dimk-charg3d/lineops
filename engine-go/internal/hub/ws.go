// Package hub is the Go WebSocket layer of LineOps. It mirrors the live
// contract in server/app.mjs (wss.on('connection')) and server/host.mjs
// (ShiftHost.onMessage): auth first, then state; no easter_egg.
package hub

import (
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/gorilla/websocket"
)

// Roles from server/host.mjs:22.
const (
	RoleDispatcher = "DISPATCHER"
	RoleShiftLead  = "SHIFT_LEAD"
	RoleEngineer   = "ENGINEER"
)

// Close codes from docs/go-migration-contract.md:60-62.
const (
	CloseAuthTimeout      = 4001
	CloseUnauthorized     = 4003
	CloseUnknownWorker    = 4004
	CloseSessionPreempted = 4009
	CloseRoomClosed       = 4410
	CloseRateLimited      = 1008
	CloseTooLarge         = 1009
)

const (
	closeBadRequest     = 4000 // malformed frame before auth, as in app.mjs:1683
	commandUnknownError = "unknown_command"
)

// RateLimit is a token bucket: Burst messages at once, then PerSec per second.
type RateLimit struct {
	PerSec float64
	Burst  int
}

// Options carries the WS deadlines and limits. Defaults match server/app.mjs;
// tests use shorter deadlines so the contract can be checked without waiting
// five seconds or allocating 25 MB.
type Options struct {
	AuthTimeout time.Duration
	Heartbeat   time.Duration
	TickEvery   time.Duration
	// NoClock keeps TickEvery for explicit Tick() steps but does not start the
	// background ticker. Used by the differential driver and unit tests.
	NoClock       bool
	SmallPayload  int64
	MaxPayload    int64
	FloodClose    int
	FloodWindow   time.Duration
	OutboundQueue int
	WriteTimeout  time.Duration
	DeskRate      RateLimit
	EngineerRate  RateLimit
	// MaxRooms caps simultaneously open shifts; a full manager evicts the
	// oldest room without a desk client (server/rooms.mjs maxRooms = 5).
	MaxRooms  int
	Now       func() time.Time
	IsRevoked func(jti, sid string) bool
	// OnSessionOpen/OnSessionClose feed the HTTP session registry
	// (server/app.mjs:1748,1785): a socket changes activeSockets and the
	// ONLINE/IDLE transition. They are nil in hub-only tests.
	OnSessionOpen  func(claims auth.Claims)
	OnSessionClose func(sid string)
	// OnClose runs after a room is marked closed but before its clock stops, so
	// the integration layer can persist the final snapshot and archive summary
	// (Node rooms.close does this in server/rooms.mjs:127-142).
	OnClose func(*Room, string)
}

// DefaultOptions returns the values from server/app.mjs:56,86,97-99,107.
func DefaultOptions() Options {
	return Options{
		AuthTimeout:   5 * time.Second,
		Heartbeat:     15 * time.Second,
		TickEvery:     100 * time.Millisecond,
		SmallPayload:  64 * 1024,
		MaxPayload:    25 * 1024 * 1024,
		FloodClose:    500,
		FloodWindow:   10 * time.Second,
		OutboundQueue: 256,
		WriteTimeout:  2 * time.Second,
		DeskRate:      RateLimit{PerSec: 30, Burst: 300},
		EngineerRate:  RateLimit{PerSec: 5, Burst: 60},
		MaxRooms:      5,
	}
}

func (o Options) withDefaults() Options {
	d := DefaultOptions()
	if o.AuthTimeout <= 0 {
		o.AuthTimeout = d.AuthTimeout
	}
	if o.Heartbeat <= 0 {
		o.Heartbeat = d.Heartbeat
	}
	if o.TickEvery <= 0 {
		o.TickEvery = d.TickEvery
	}
	if o.SmallPayload <= 0 {
		o.SmallPayload = d.SmallPayload
	}
	if o.MaxPayload <= 0 {
		o.MaxPayload = d.MaxPayload
	}
	if o.FloodClose <= 0 {
		o.FloodClose = d.FloodClose
	}
	if o.FloodWindow <= 0 {
		o.FloodWindow = d.FloodWindow
	}
	if o.OutboundQueue <= 0 {
		o.OutboundQueue = d.OutboundQueue
	}
	if o.WriteTimeout <= 0 {
		o.WriteTimeout = d.WriteTimeout
	}
	if o.DeskRate.Burst <= 0 {
		o.DeskRate = d.DeskRate
	}
	if o.EngineerRate.Burst <= 0 {
		o.EngineerRate = d.EngineerRate
	}
	if o.MaxRooms <= 0 {
		o.MaxRooms = d.MaxRooms
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	return o
}

// RegisterWS serves the /ws endpoint with contract defaults.
func RegisterWS(mux *http.ServeMux, rooms *RoomManager, secret []byte) {
	RegisterWSWith(mux, rooms, secret, DefaultOptions())
}

// RegisterWSWith is RegisterWS with explicit deadlines and limits.
func RegisterWSWith(mux *http.ServeMux, rooms *RoomManager, secret []byte, opts Options) {
	o := opts.withDefaults()
	upgrader := websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 4096,
		CheckOrigin:     sameOrigin,
	}
	mux.Handle("/ws", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		ws.SetReadLimit(o.SmallPayload)
		c := &Client{
			ws:           ws,
			send:         make(chan []byte, o.OutboundQueue),
			closeReq:     make(chan closeInfo, 1),
			closeWritten: make(chan struct{}),
			done:         make(chan struct{}),
			opts:         o,
			writeTimeout: o.WriteTimeout,
		}
		c.alive.Store(true)
		ws.SetPongHandler(func(string) error {
			c.alive.Store(true)
			return nil
		})
		go c.writePump()

		authTimer := time.AfterFunc(o.AuthTimeout, func() {
			if !c.authed() {
				c.requestClose(CloseAuthTimeout, "auth_timeout")
			}
		})
		defer func() {
			authTimer.Stop()
			// The write pump owes a close frame; do not tear down the TCP
			// connection before it has been flushed.
			if c.finished.Load() {
				select {
				case <-c.closeWritten:
				case <-time.After(c.writeTimeout):
				}
			}
			c.finish()
		}()

		var bucket *rateBucket
		limit := o.SmallPayload
		var dropped int
		var dropSince time.Time
		sessionSID := ""
		defer func() {
			if sessionSID != "" && o.OnSessionClose != nil {
				o.OnSessionClose(sessionSID)
			}
		}()

		for {
			_, raw, err := c.ws.ReadMessage()
			if err != nil {
				if websocket.IsCloseError(err, websocket.CloseMessageTooBig) {
					c.requestClose(CloseTooLarge, "too_large")
				}
				return
			}
			if int64(len(raw)) > limit {
				c.requestClose(CloseTooLarge, "too_large")
				return
			}
			var msg map[string]json.RawMessage
			if err := json.Unmarshal(raw, &msg); err != nil || len(msg) == 0 {
				if !c.authed() {
					c.requestClose(closeBadRequest, "bad_request")
					return
				}
				continue
			}
			kind := stringField(msg, "t")

			// Nothing except auth is processed before authentication: no
			// commands, no state, no ack, no room information.
			if !c.authed() {
				if kind != "auth" {
					continue
				}
				// The carry-forward ruling requires ParseAccessToken here:
				// plain ParseJWT would accept refresh tokens (app.mjs:1692
				// rejects them explicitly).
				claims, err := auth.ParseAccessToken(stringField(msg, "token"), secret)
				if err != nil || !validRole(claims.Role) || (o.IsRevoked != nil && o.IsRevoked(claims.JTI, claims.SID)) {
					c.requestClose(CloseUnauthorized, "unauthorized")
					return
				}
				room, ok := rooms.Get(claims.Room)
				if !ok {
					c.enqueue(map[string]any{"t": "room_closed", "reason": "closed"}, true)
					c.requestClose(CloseRoomClosed, "room_closed")
					return
				}
				if claims.Role == RoleEngineer && !room.Host.HasWorker(claims.WorkerID) {
					c.requestClose(CloseUnknownWorker, "unknown_worker")
					return
				}
				c.role.Store(claims.Role)
				c.setIdentity(claims)
				sessionSID = claims.SID
				if sessionSID != "" && o.OnSessionOpen != nil {
					o.OnSessionOpen(claims)
				}
				c.mu.Lock()
				c.room = room
				c.mu.Unlock()
				if c.finished.Load() {
					return // auth deadline (or kick) won the race
				}
				c.markAuthed()
				authTimer.Stop()
				ws.SetReadLimit(o.MaxPayload)
				limit = o.MaxPayload

				rate := o.DeskRate
				if claims.Role == RoleEngineer {
					rate = o.EngineerRate
				}
				bucket = &rateBucket{tokens: float64(rate.Burst), burst: float64(rate.Burst), perSec: rate.PerSec, at: o.Now()}
				dropSince = o.Now()

				// A reconnect of the same session preempts the older socket.
				room.Host.Preempt(c)

				// ready is queued before AddClient, so state can never overtake it.
				c.enqueue(map[string]any{
					"t": "ready", "role": claims.Role,
					"workerId": nullable(claims.WorkerID), "room": room.Code,
				}, true)
				room.Host.AddClient(c)
				continue
			}

			if bucket != nil && !bucket.allow(o.Now()) {
				now := o.Now()
				if now.Sub(dropSince) > o.FloodWindow {
					dropSince = now
					dropped = 0
				}
				dropped++
				if kind == "cmd" {
					if rawID, hasID := msg["id"]; hasID && len(rawID) > 0 {
						var id any
						_ = json.Unmarshal(rawID, &id)
						c.enqueue(map[string]any{
							"t": "ack", "id": id, "ok": false,
							"error": "rate_limited", "message": "Слишком много действий подряд, повторите через секунду",
						}, false)
					}
				}
				if dropped >= o.FloodClose {
					c.requestClose(CloseRateLimited, "rate_limited")
					return
				}
				continue
			}
			c.room.Host.OnMessage(c, msg)
		}
	}))
}

func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true // non-browser clients (including tests) send no Origin
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

func validRole(role string) bool {
	return role == RoleDispatcher || role == RoleShiftLead || role == RoleEngineer
}

func stringField(m map[string]json.RawMessage, key string) string {
	raw, ok := m[key]
	if !ok {
		return ""
	}
	var s string
	_ = json.Unmarshal(raw, &s)
	return s
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

type rateBucket struct {
	tokens float64
	burst  float64
	perSec float64
	at     time.Time
}

func (b *rateBucket) allow(now time.Time) bool {
	if dt := now.Sub(b.at).Seconds(); dt > 0 {
		b.tokens = math.Min(b.burst, b.tokens+dt*b.perSec)
		b.at = now
	}
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// Client is one authenticated-or-pending socket. The read loop owns protocol
// state; the write pump is the only goroutine writing data frames.
type Client struct {
	ws           *websocket.Conn
	send         chan []byte
	closeReq     chan closeInfo
	closeWritten chan struct{}
	closeWOnce   sync.Once
	done         chan struct{}
	doneOnce     sync.Once
	finished     atomic.Bool
	authedFlag   atomic.Bool
	alive        atomic.Bool
	opts         Options
	writeTimeout time.Duration

	mu      sync.Mutex
	dropped int
	seenRev int64
	sentRev int64
	sentAt  time.Time
	ident   clientIdentity
	room    *Room
	// lastGpsFix/gpsAt are the per-socket GPS throttle and outlier state from
	// server/host.mjs:968-1003.
	lastGpsFix *gpsClientFix
	gpsAt      int64

	role atomic.Value // string
}

type closeInfo struct {
	code   int
	reason string
}

type gpsClientFix struct {
	X float64
	Y float64
	T int64
}

type clientIdentity struct {
	SID      string
	Dev      string
	DevName  string
	DeviceID string
	Login    string
	WorkerID string
	JTI      string
}

func (c *Client) setIdentity(claims auth.Claims) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ident = clientIdentity{
		SID: claims.SID, Dev: claims.Dev, DevName: claims.DevName, DeviceID: claims.DeviceID,
		Login: claims.Login, WorkerID: claims.WorkerID, JTI: claims.JTI,
	}
}

func (c *Client) identity() clientIdentity {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ident
}

func (c *Client) Role() string {
	if v := c.role.Load(); v != nil {
		return v.(string)
	}
	return ""
}

func (c *Client) WorkerID() string { return c.identity().WorkerID }
func (c *Client) Login() string    { return c.identity().Login }
func (c *Client) SID() string      { return c.identity().SID }
func (c *Client) Dev() string      { return c.identity().Dev }
func (c *Client) DevName() string  { return c.identity().DevName }
func (c *Client) DeviceID() string { return c.identity().DeviceID }
func (c *Client) JTI() string      { return c.identity().JTI }

func (c *Client) markAuthed()  { c.authedFlag.Store(true) }
func (c *Client) authed() bool { return c.authedFlag.Load() }

// enqueue never blocks the hub indefinitely: non-critical frames (tick,
// state, presence, hb) are dropped when the socket is congested, matching the
// "skipped publish" policy in server/host.mjs:612-625.
func (c *Client) enqueue(v any, critical bool) bool {
	if c.finished.Load() {
		return false
	}
	b, err := json.Marshal(v)
	if err != nil {
		return false
	}
	select {
	case c.send <- b:
		return true
	default:
	}
	if critical {
		timer := time.NewTimer(c.writeTimeout)
		defer timer.Stop()
		select {
		case c.send <- b:
			return true
		case <-timer.C:
		case <-c.done:
		}
	}
	c.mu.Lock()
	c.dropped++
	c.mu.Unlock()
	return false
}

// requestClose may be called from any goroutine. The write pump drains frames
// queued before the request (ready, room_closed, session_preempted, ack) and
// only then writes the close frame, so clients see the reason first.
func (c *Client) requestClose(code int, reason string) {
	if c.finished.Swap(true) {
		return
	}
	select {
	case c.closeReq <- closeInfo{code: code, reason: reason}:
	default:
	}
}

func (c *Client) finish() {
	c.doneOnce.Do(func() {
		close(c.done)
		c.finished.Store(true)
		_ = c.ws.Close()
		c.mu.Lock()
		room := c.room
		c.mu.Unlock()
		if room != nil {
			room.Host.RemoveClient(c)
		}
	})
}

func (c *Client) writePump() {
	hb := time.NewTicker(c.opts.Heartbeat)
	defer hb.Stop()
	for {
		select {
		case b := <-c.send:
			if !c.writeFrame(b) {
				c.finish()
				return
			}
		case req := <-c.closeReq:
			c.drainAndClose(req)
			return
		case <-hb.C:
			if !c.alive.Load() {
				// Same as conn.dead() in app.mjs:1649: terminate without a frame.
				c.finished.Store(true)
				c.finish()
				return
			}
			c.alive.Store(false)
			deadline := time.Now().Add(c.writeTimeout)
			if err := c.ws.WriteControl(websocket.PingMessage, nil, deadline); err != nil {
				c.finish()
				return
			}
			if c.authed() {
				c.enqueue(map[string]any{"t": "hb", "ts": c.opts.Now().UnixMilli()}, false)
			}
		case <-c.done:
			return
		}
	}
}

func (c *Client) writeFrame(b []byte) bool {
	_ = c.ws.SetWriteDeadline(time.Now().Add(c.writeTimeout))
	return c.ws.WriteMessage(websocket.TextMessage, b) == nil
}

func (c *Client) drainAndClose(req closeInfo) {
	defer c.finish()
	for {
		select {
		case b := <-c.send:
			if !c.writeFrame(b) {
				c.closeWOnce.Do(func() { close(c.closeWritten) })
				return
			}
		default:
			deadline := time.Now().Add(c.writeTimeout)
			_ = c.ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(req.code, req.reason), deadline)
			c.closeWOnce.Do(func() { close(c.closeWritten) })
			return
		}
	}
}

func (c *Client) recordSeen(rev int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.seenRev = rev
}

func (c *Client) seen() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.seenRev
}
