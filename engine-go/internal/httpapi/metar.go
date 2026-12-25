package httpapi

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

const (
	metarTTL        = 5 * time.Minute
	metarStaleMax   = 60 * time.Minute
	metarUUEEURL    = "https://aviationweather.gov/api/data/metar?ids=UUEE&format=raw"
	metarFetchLimit = 8 * time.Second
)

type metarCacheEntry struct {
	raw string
	at  time.Time
}

type metarFlight struct {
	done chan struct{}
	raw  string
	err  error
}

type metarWeather struct {
	Mode        string
	Reason      string
	TempC       *int
	VisibilityM *int
	Phenomena   []string
}

var (
	metarTempRe = regexp.MustCompile(`^M?\d{2}/(M?\d{2})?$`)
	metarVisRe  = regexp.MustCompile(`^\d{4}$`)
	metarWxRe   = regexp.MustCompile(`^(\+|-|VC)?(MI|BC|PR|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)+$`)
)

// parseMetarWeather is parseMetarWeather() from src/core/weather.ts:34-60.
func parseMetarWeather(raw string) metarWeather {
	tokens := strings.Fields(strings.TrimSpace(raw))
	var tempC *int
	for _, tok := range tokens {
		if metarTempRe.MatchString(tok) {
			sign := 1
			body := tok
			if strings.HasPrefix(body, "M") {
				sign = -1
				body = body[1:]
			}
			if len(body) >= 2 {
				if n, err := strconv.Atoi(body[:2]); err == nil {
					v := sign * n
					tempC = &v
				}
			}
			break
		}
	}
	var visibilityM *int
	hasCAVOK := false
	for _, tok := range tokens {
		if tok == "CAVOK" {
			hasCAVOK = true
			break
		}
	}
	if hasCAVOK {
		v := 10000
		visibilityM = &v
	} else {
		for i, tok := range tokens {
			if i > 2 && metarVisRe.MatchString(tok) {
				if n, err := strconv.Atoi(tok); err == nil {
					v := n
					visibilityM = &v
					break
				}
			}
		}
	}
	phenomena := make([]string, 0)
	for _, tok := range tokens {
		if metarWxRe.MatchString(tok) && !strings.HasPrefix(tok, "RE") {
			phenomena = append(phenomena, tok)
		}
	}
	has := func(re *regexp.Regexp) bool {
		for _, p := range phenomena {
			if re.MatchString(p) {
				return true
			}
		}
		return false
	}
	reFz := regexp.MustCompile(`FZ(RA|DZ|FG)`)
	reRain := regexp.MustCompile(`(RA|DZ)`)
	reSnow := regexp.MustCompile(`(SN|SG|PL|IC)`)
	reFog := regexp.MustCompile(`FG`)
	switch {
	case has(reFz) || (tempC != nil && *tempC <= 0 && has(reRain)):
		return metarWeather{Mode: "ICE", Reason: "переохлаждённые осадки или дождь при минусовой температуре", TempC: tempC, VisibilityM: visibilityM, Phenomena: phenomena}
	case has(reSnow):
		return metarWeather{Mode: "BLIZZARD", Reason: "снег в сводке", TempC: tempC, VisibilityM: visibilityM, Phenomena: phenomena}
	case has(reFog) || (visibilityM != nil && *visibilityM < 1000):
		vis := "—"
		if visibilityM != nil {
			vis = strconv.Itoa(*visibilityM)
		}
		return metarWeather{Mode: "FOG", Reason: fmt.Sprintf("туман / видимость %s м", vis), TempC: tempC, VisibilityM: visibilityM, Phenomena: phenomena}
	case has(reRain):
		return metarWeather{Mode: "RAIN", Reason: "дождь или морось в сводке", TempC: tempC, VisibilityM: visibilityM, Phenomena: phenomena}
	default:
		return metarWeather{Mode: "CLEAR", Reason: "значимых явлений нет", TempC: tempC, VisibilityM: visibilityM, Phenomena: phenomena}
	}
}

// fetchMetarUUEE mirrors fetchMetarUUEE() in server/app.mjs:260-272.
func fetchMetarUUEE(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, metarFetchLimit)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, metarUUEEURL, nil)
	if err != nil {
		return "", err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", fmt.Errorf("metar_http_%d", res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return "", err
	}
	scanner := bufio.NewScanner(strings.NewReader(string(body)))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if strings.HasPrefix(line, "METAR") || strings.HasPrefix(line, "SPECI") || strings.HasPrefix(line, "UUEE") {
			return line, nil
		}
	}
	return "", fmt.Errorf("metar_empty")
}

type metarResult struct {
	Raw    string
	AgeSec int64
	Cached bool
	Stale  bool
}

// getMetar is getMetar() from server/app.mjs:463-484: 5-minute cache,
// single-flight on stale/expired entries, and a one-hour stale fallback when
// the upstream is down.
func (d *deps) getMetar(ctx context.Context) (metarResult, error) {
	fetch := d.MetarFetch
	if fetch == nil {
		fetch = fetchMetarUUEE
	}
	t := d.Now()
	d.metarMu.Lock()
	if d.metarCache != nil && t.Sub(d.metarCache.at) < metarTTL {
		res := metarResult{Raw: d.metarCache.raw, AgeSec: int64(math.Round(t.Sub(d.metarCache.at).Seconds())), Cached: true}
		d.metarMu.Unlock()
		return res, nil
	}
	if flight := d.metarInflight; flight != nil {
		d.metarMu.Unlock()
		<-flight.done
		if flight.err == nil {
			return metarResult{Raw: flight.raw, AgeSec: 0, Cached: false, Stale: false}, nil
		}
		return d.metarStaleOrErr(t, flight.err)
	}
	flight := &metarFlight{done: make(chan struct{})}
	d.metarInflight = flight
	d.metarMu.Unlock()

	raw, err := fetch(ctx)

	d.metarMu.Lock()
	flight.raw, flight.err = raw, err
	if err == nil {
		if d.metarCache == nil || d.metarCache.raw != raw || t.Sub(d.metarCache.at) >= metarTTL {
			d.metarCache = &metarCacheEntry{raw: raw, at: d.Now()}
		}
	}
	if d.metarInflight == flight {
		d.metarInflight = nil
	}
	close(flight.done)
	d.metarMu.Unlock()

	if err == nil {
		return metarResult{Raw: raw, AgeSec: 0, Cached: false, Stale: false}, nil
	}
	return d.metarStaleOrErr(t, err)
}

func (d *deps) metarStaleOrErr(t time.Time, cause error) (metarResult, error) {
	d.metarMu.Lock()
	cache := d.metarCache
	d.metarMu.Unlock()
	if cache != nil && t.Sub(cache.at) < metarStaleMax {
		return metarResult{
			Raw: cache.raw, AgeSec: int64(math.Round(t.Sub(cache.at).Seconds())),
			Cached: true, Stale: true,
		}, nil
	}
	return metarResult{}, cause
}

// weatherMetar is POST /api/weather/metar (server/app.mjs:1393-1406).
func (d *deps) weatherMetar(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.access(w, r)
	if !ok {
		return
	}
	room, ok := d.Rooms.Get(claims.Room)
	if !ok {
		writeError(w, r, http.StatusGone, "room_closed")
		return
	}
	got, err := d.getMetar(r.Context())
	if err != nil {
		if d.log != nil {
			d.log.Printf("metar_failed: %v", err)
		}
		writeError(w, r, http.StatusBadGateway, "metar_unavailable")
		return
	}
	wx := parseMetarWeather(got.Raw)
	tokens := strings.Fields(got.Raw)
	stamp := got.Raw
	if len(tokens) >= 3 {
		stamp = strings.Join(tokens[:3], " ")
	} else if len(tokens) > 0 {
		stamp = strings.Join(tokens, " ")
	}
	cmdRaw, _ := json.Marshal(map[string]any{
		"type": string(engine.CmdSetWeather), "mode": wx.Mode, "source": stamp,
	})
	rejected, execErr := room.Host.ExecuteExternal(claims.Login, claims.Role, cmdRaw)
	if rejected != "" {
		writeError(w, r, http.StatusForbidden, rejected)
		return
	}
	if execErr != nil {
		writeError(w, r, http.StatusInternalServerError, "internal")
		return
	}
	var temp any
	if wx.TempC != nil {
		temp = *wx.TempC
	}
	var vis any
	if wx.VisibilityM != nil {
		vis = *wx.VisibilityM
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"raw": got.Raw, "mode": wx.Mode, "reason": wx.Reason,
		"tempC": temp, "visibilityM": vis,
		"cached": got.Cached, "stale": got.Stale, "ageSec": got.AgeSec,
	})
}
