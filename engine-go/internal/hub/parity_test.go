package hub

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

const paritySnapshot = `{"v":1,"state":{
  "simClockSec":100,"simSpeed":1,"isPaused":false,
  "airfieldMode":"CUSTOM",
  "customElements":[{"id":"MS-01","kind":"STAND","label":"МС-01","x":40,"y":40,"aircraftType":"Airbus A320"}],
  "customConnections":[],
  "workers":[
    {"id":"w1","name":"Иван","categoryCode":"B1","status":"FREE_STATIONARY","baseId":"BASE1","x":10,"y":10,"vehicle":"WALK"},
    {"id":"w2","name":"Пётр","categoryCode":"B2","status":"FREE_STATIONARY","baseId":"BASE1","x":20,"y":20,"vehicle":"WALK","externalAck":true}
  ],
  "tasks":[
    {"id":"T1","standId":"MS-01","standLabel":"МС-01","aircraftType":"Airbus A320","categoryCode":"B1","priority":"AOG","basePriority":"URGENT","status":"WORKING","crew":[{"workerId":"w1","workerName":"Иван"}],"arrivedCount":1,"targetWorkSec":40,"elapsedWorkSec":10,"priorityLog":[{"atSimSec":1,"from":"URGENT","to":"AOG","by":"ENGINEER"}]}
  ],
  "notifications":[{"id":"N1","taskId":"T1","workerId":"w1","status":"ACCEPTED"}],
  "closures":[],"requests":[],"emergency":null,"manualAckWorkerIds":[]
}}`

func parityRoom(t *testing.T, opts Options) (*Room, *RoomManager) {
	t.Helper()
	st := newTestStore(t)
	rooms := NewRoomManagerWith(opts)
	t.Cleanup(rooms.CloseAll)
	room, err := rooms.Create("PARI", []byte(paritySnapshot), st)
	if err != nil {
		t.Fatalf("create parity room: %v", err)
	}
	return room, rooms
}

func fakeClient(role, login, workerID string, dev string) *Client {
	c := &Client{send: make(chan []byte, 256), closeReq: make(chan closeInfo, 4), done: make(chan struct{})}
	c.role.Store(role)
	c.setIdentity(auth.Claims{Role: role, Login: login, WorkerID: workerID, Dev: dev})
	return c
}

func popFrame(t *testing.T, c *Client) map[string]json.RawMessage {
	t.Helper()
	select {
	case b := <-c.send:
		var m map[string]json.RawMessage
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatalf("decode frame %s: %v", b, err)
		}
		return m
	default:
		t.Fatal("no frame queued")
		return nil
	}
}

func noFrameNow(t *testing.T, c *Client) {
	t.Helper()
	select {
	case b := <-c.send:
		t.Fatalf("unexpected frame: %s", b)
	default:
	}
}

func TestEngineerRejectionsSendErrorFrameAndLog(t *testing.T) {
	opts := testOptions()
	_, room, st := newTestRoom(t, opts)
	host := room.Host
	eng := fakeClient(RoleEngineer, "w1", "w1", "")
	host.AddClient(eng)
	// host + snapshot
	_ = popFrame(t, eng)
	_ = popFrame(t, eng)

	host.OnMessage(eng, map[string]json.RawMessage{
		"t":   json.RawMessage(`"cmd"`),
		"id":  json.RawMessage(`7`),
		"cmd": json.RawMessage(`{"type":"RESPOND","notificationId":"nope","accept":true}`),
	})
	ack := popFrame(t, eng)
	if fieldString(ack, "error") != "not_yours" {
		t.Fatalf("ack = %v", ack)
	}
	if fieldString(ack, "message") != CommandErrors["not_yours"] {
		t.Fatalf("ack message = %q", fieldString(ack, "message"))
	}
	errFrame := popFrame(t, eng)
	if msgType(errFrame) != "error" || fieldString(errFrame, "code") != "not_yours" || fieldString(errFrame, "message") != CommandErrors["not_yours"] {
		t.Fatalf("error frame = %v", errFrame)
	}
	// Rejected command is journaled.
	events, err := st.ListEvents(testRoom, 20)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, ev := range events {
		if ev.Type == "command_rejected" {
			var data map[string]any
			_ = json.Unmarshal(ev.Data, &data)
			if data["code"] == "not_yours" && data["type"] == "RESPOND" {
				found = true
			}
		}
	}
	if !found {
		t.Fatalf("command_rejected event missing: %+v", events)
	}

	// Engineer cannot use GPS commands from the cmd channel, nor desk commands.
	host.OnMessage(eng, map[string]json.RawMessage{
		"t":   json.RawMessage(`"cmd"`),
		"id":  json.RawMessage(`8`),
		"cmd": json.RawMessage(`{"type":"GPS_FIX","workerId":"w1","x":10,"y":10,"accuracyM":5}`),
	})
	if popFrame(t, eng)["error"] == nil {
		t.Fatal("engineer GPS_FIX was not rejected")
	}
	if got := fieldString(popFrame(t, eng), "code"); got != "forbidden" {
		t.Fatalf("GPS_FIX error frame code = %q, want forbidden", got)
	}
}

func TestEngineerPriorityUsesBasePriorityAndDeskCommandSet(t *testing.T) {
	opts := testOptions()
	room, _ := parityRoom(t, opts)
	host := room.Host
	eng := fakeClient(RoleEngineer, "w1", "w1", "")
	host.AddClient(eng)
	_ = popFrame(t, eng)
	_ = popFrame(t, eng)

	// Only reverting to basePriority URGENT is allowed from AOG.
	host.OnMessage(eng, map[string]json.RawMessage{"t": json.RawMessage(`"cmd"`), "id": json.RawMessage(`1`), "cmd": json.RawMessage(`{"type":"SET_PRIORITY","taskId":"T1","priority":"ROUTINE"}`)})
	if got := fieldString(popFrame(t, eng), "error"); got != "bad_priority" {
		t.Fatalf("ROUTINE from AOG error = %q", got)
	}
	_ = popFrame(t, eng)
	host.OnMessage(eng, map[string]json.RawMessage{"t": json.RawMessage(`"cmd"`), "id": json.RawMessage(`2`), "cmd": json.RawMessage(`{"type":"SET_PRIORITY","taskId":"T1","priority":"URGENT","by":"DISPATCHER","workerId":"w2"}`)})
	ack := popFrame(t, eng)
	if string(ack["ok"]) != "true" {
		t.Fatalf("revert ack = %v", ack)
	}
	st := host.State()
	task := st.Tasks[0]
	if task.Priority != "URGENT" || len(task.PriorityLog) == 0 || task.PriorityLog[len(task.PriorityLog)-1].By != "ENGINEER" {
		t.Fatalf("priority change = %+v", task.PriorityLog)
	}
	// Desk commands rejected by Node for desk.
	desk := fakeClient(RoleDispatcher, "disp", "", "")
	host.AddClient(desk)
	_ = popFrame(t, desk) // state
	_ = popFrame(t, desk) // presence
	for _, body := range []string{
		`{"type":"GPS_FIX","workerId":"w1","x":1,"y":1,"accuracyM":5}`,
		`{"type":"GPS_CLEAR","workerId":"w1"}`,
		`{"type":"CLOSE_ON_ROUTE","taskId":"T1"}`,
		`{"type":"SET_LIVE_WORKER","workerId":"w1","live":true}`,
		`{"type":"SUBMIT_REQUEST","request":{"id":"R"}}`,
	} {
		host.OnMessage(desk, map[string]json.RawMessage{"t": json.RawMessage(`"cmd"`), "id": json.RawMessage(`3`), "cmd": json.RawMessage(body)})
		ack := popFrame(t, desk)
		var typ string
		var raw struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal([]byte(body), &raw)
		typ = raw.Type
		if fieldString(ack, "error") != "unknown_command" {
			t.Fatalf("desk %s error = %q, want unknown_command", typ, fieldString(ack, "error"))
		}
	}
	// Dispatcher cannot pin a worker; shift lead can.
	host.OnMessage(desk, map[string]json.RawMessage{"t": json.RawMessage(`"cmd"`), "id": json.RawMessage(`4`), "cmd": json.RawMessage(`{"type":"CREATE_CALL","task":{"id":"TP","standId":"MS-01","aircraftType":"Airbus A320","categoryCode":"B1","priority":"URGENT","pinnedWorkerId":"w1"}}`)})
	if got := fieldString(popFrame(t, desk), "error"); got != "shift_lead_only" {
		t.Fatalf("dispatcher pinnedWorkerId error = %q", got)
	}
}

func TestLiveWorkerManualAckAndPresenceParity(t *testing.T) {
	opts := testOptions()
	room, _ := parityRoom(t, opts)
	host := room.Host

	desk1 := fakeClient(RoleDispatcher, "disp", "", "D001")
	host.AddClient(desk1)
	_ = popFrame(t, desk1) // state
	firstPresence := popFrame(t, desk1)
	if msgType(firstPresence) != "presence" {
		t.Fatalf("desk first presence = %v", firstPresence)
	}
	eng := fakeClient(RoleEngineer, "w1", "w1", "E001")
	host.AddClient(eng)
	hostFrames := []map[string]json.RawMessage{popFrame(t, eng), popFrame(t, eng)}
	for _, f := range hostFrames {
		if msgType(f) == "presence" {
			t.Fatal("engineer received presence frame")
		}
	}
	// Desk learned about the connected engineer; manualAck includes connected
	// engineer w1 and externalAck worker w2.
	if got := msgType(popFrame(t, desk1)); got != "presence" {
		t.Fatalf("desk presence after engineer connect = %q", got)
	}
	w1 := host.State().Workers[0]
	if w1.IsLiveSession == nil || !*w1.IsLiveSession {
		t.Fatal("SET_LIVE_WORKER live=true was not applied on engineer connect")
	}
	if got := strings.Join(host.State().ManualAckWorkerIds, ","); got != "w1,w2" {
		t.Fatalf("manualAck after connect = %q, want w1,w2", got)
	}

	// Second desk: presence goes only to desks, with login/role/count/devices.
	desk2 := fakeClient(RoleShiftLead, "lead", "", "L001")
	host.AddClient(desk2)
	_ = popFrame(t, desk2) // state
	p2 := popFrame(t, desk2)
	if msgType(p2) != "presence" {
		t.Fatalf("desk2 initial presence = %v", p2)
	}
	if got := msgType(popFrame(t, desk1)); got != "presence" {
		t.Fatalf("desk1 got %q on desk2 connect", got)
	}
	var desks []map[string]any
	if err := json.Unmarshal(p2["desks"], &desks); err != nil {
		t.Fatal(err)
	}
	if len(desks) != 2 || desks[0]["role"] != RoleDispatcher || desks[0]["login"] != "disp" || desks[0]["count"] != float64(1) {
		t.Fatalf("desks = %v", desks)
	}
	devs, _ := desks[0]["devices"].([]any)
	if len(devs) != 1 || devs[0] != "D001" {
		t.Fatalf("desk devices = %v", desks[0]["devices"])
	}
	noFrameNow(t, eng) // no presence noise to engineer

	// SET_MANUAL_ACK replaces desk set and is merged with connected engineers + externalAck.
	host.OnMessage(desk1, map[string]json.RawMessage{
		"t": json.RawMessage(`"cmd"`), "id": json.RawMessage(`1`),
		"cmd": json.RawMessage(`{"type":"SET_MANUAL_ACK","workerIds":["w2"]}`),
	})
	_ = popFrame(t, desk1) // ack
	if got := strings.Join(host.State().ManualAckWorkerIds, ","); got != "w2,w1" {
		t.Fatalf("manualAck after SET_MANUAL_ACK = %q", got)
	}
	host.RemoveClient(eng)
	// w2 stays due to externalAck, w1 removed; engineer live=false.
	if got := strings.Join(host.State().ManualAckWorkerIds, ","); got != "w2" {
		t.Fatalf("manualAck after disconnect = %q, want w2", got)
	}
	w1 = host.State().Workers[0]
	if w1.IsLiveSession == nil || *w1.IsLiveSession {
		t.Fatal("SET_LIVE_WORKER live=false was not applied on engineer disconnect")
	}
	// Presence from disconnect went to desks only.
	if got := msgType(popFrame(t, desk1)); got != "presence" {
		t.Fatalf("desk1 after engineer disconnect = %q", got)
	}
}

func TestChatWireShapeInMemoryUpdateAndHistory(t *testing.T) {
	opts := testOptions()
	room, _ := parityRoom(t, opts)
	host := room.Host
	sender := fakeClient(RoleEngineer, "w1", "w1", "")
	receiver := fakeClient(RoleDispatcher, "disp", "", "")
	host.AddClient(receiver)
	_ = popFrame(t, receiver) // state
	_ = popFrame(t, receiver) // presence
	host.AddClient(sender)
	_ = popFrame(t, sender) // host
	_ = popFrame(t, sender) // snapshot
	if got := msgType(popFrame(t, receiver)); got != "presence" {
		t.Fatalf("desk after engineer connect = %q", got)
	}

	host.OnMessage(sender, map[string]json.RawMessage{
		"t":       json.RawMessage(`"chat_msg"`),
		"message": json.RawMessage(`{"id":"m1","recipientId":"all","text":"привет","senderName":"Иван"}`),
	})
	env := popFrame(t, receiver)
	if msgType(env) != "chat_msg" {
		t.Fatalf("chat msg frame = %v", env)
	}
	var msg map[string]any
	if err := json.Unmarshal(env["message"], &msg); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"stand", "tail", "photoUrl", "videoUrl", "fileUrl", "fileName", "fileSize", "audioUrl", "audioDuration", "transcription"} {
		if v, ok := msg[key]; !ok || v != nil {
			t.Fatalf("initial chat field %s = %v (present=%v), want null", key, v, ok)
		}
	}
	for _, key := range []string{"edited", "editedAt", "deletedForEveryone", "reactions", "createdAt"} {
		if _, ok := msg[key]; ok {
			t.Fatalf("initial chat must omit %s: %v", key, msg)
		}
	}
	if msg["read"] != false || msg["senderId"] != "w1" || msg["senderRole"] != RoleEngineer {
		t.Fatalf("initial chat fields = %v", msg)
	}

	// Edit + reaction update mutates the in-memory chat entry and broadcasts chat_updated.
	host.OnMessage(sender, map[string]json.RawMessage{
		"t": json.RawMessage(`"chat_update"`), "id": json.RawMessage(`"m1"`),
		"text": json.RawMessage(`"исправлено"`), "reaction": json.RawMessage(`"👍"`),
	})
	upd := popFrame(t, receiver)
	if msgType(upd) != "chat_updated" {
		t.Fatalf("update frame = %v", upd)
	}
	var updated map[string]any
	if err := json.Unmarshal(upd["message"], &updated); err != nil {
		t.Fatal(err)
	}
	if updated["text"] != "исправлено" || updated["edited"] != true || updated["editedAt"] == nil {
		t.Fatalf("updated = %v", updated)
	}
	react, _ := updated["reactions"].(map[string]any)
	if react == nil || len(react["👍"].([]any)) != 1 {
		t.Fatalf("reactions = %v", updated["reactions"])
	}
	// Sender also receives broadcast (Node broadcasts to all clients).
	if got := msgType(popFrame(t, sender)); got != "chat_updated" {
		t.Fatalf("sender update frame = %q", got)
	}

	// History shows updated in-memory message.
	host.OnMessage(receiver, map[string]json.RawMessage{"t": json.RawMessage(`"chat_history"`), "limit": json.RawMessage(`10`)})
	hist := popFrame(t, receiver)
	var msgs []map[string]any
	if err := json.Unmarshal(hist["messages"], &msgs); err != nil || len(msgs) != 1 || msgs[0]["text"] != "исправлено" {
		t.Fatalf("history = %s (%v)", hist["messages"], err)
	}

	// Delete clears media and sets text; audioDuration is preserved like Node.
	host.OnMessage(sender, map[string]json.RawMessage{"t": json.RawMessage(`"chat_update"`), "id": json.RawMessage(`"m1"`), "deletedForEveryone": json.RawMessage(`true`)})
	delEnv := popFrame(t, receiver)
	var deleted map[string]any
	_ = json.Unmarshal(delEnv["message"], &deleted)
	if deleted["deletedForEveryone"] != true || deleted["text"] != "Сообщение удалено" || deleted["photoUrl"] != nil || deleted["fileSize"] != nil {
		t.Fatalf("deleted = %v", deleted)
	}
	// Non-owner engineer cannot edit someone else's message.
	other := fakeClient(RoleEngineer, "w2", "w2", "")
	host.AddClient(other)
	_ = popFrame(t, other)
	_ = popFrame(t, other)
	_ = popFrame(t, receiver) // presence broadcast from engineer connect
	host.OnMessage(other, map[string]json.RawMessage{"t": json.RawMessage(`"chat_update"`), "id": json.RawMessage(`"m1"`), "text": json.RawMessage(`"взлом"`)})
	noFrameNow(t, receiver)
}

func TestGPSParityOutliersClearStateAndPing(t *testing.T) {
	opts := testOptions()
	nowMs := int64(1_000_000)
	opts.Now = func() time.Time { return time.UnixMilli(nowMs) }
	room, _ := parityRoom(t, opts)
	host := room.Host
	eng := fakeClient(RoleEngineer, "w1", "w1", "")
	host.AddClient(eng)
	_ = popFrame(t, eng)
	_ = popFrame(t, eng)

	// Invalid fix missing coordinates is ignored.
	host.OnMessage(eng, map[string]json.RawMessage{"t": json.RawMessage(`"gps"`), "x": json.RawMessage(`5`)})
	w := findWorkerState(host.State(), "w1")
	if w.X == 5 || w.Y == 5 {
		t.Fatal("invalid gps fix was applied")
	}

	// Good fix updates worker.
	host.OnMessage(eng, map[string]json.RawMessage{
		"t": json.RawMessage(`"gps"`), "x": json.RawMessage(`10`), "y": json.RawMessage(`10`),
		"accuracyM": json.RawMessage(`5`),
	})
	w = findWorkerState(host.State(), "w1")
	if w.X != 10 || w.Y != 10 || w.GPS == nil || !w.GPS.Live {
		t.Fatalf("good gps fix not applied: %+v", w)
	}
	// Throttle within 250 ms.
	nowMs += 100
	host.OnMessage(eng, map[string]json.RawMessage{
		"t": json.RawMessage(`"gps"`), "x": json.RawMessage(`11`), "y": json.RawMessage(`11`),
		"accuracyM": json.RawMessage(`5`),
	})
	if findWorkerState(host.State(), "w1").X != 10 {
		t.Fatal("gps throttle not enforced")
	}
	// Accuracy > 250 logs track_error and does not update.
	nowMs += 300
	host.OnMessage(eng, map[string]json.RawMessage{
		"t": json.RawMessage(`"gps"`), "x": json.RawMessage(`12`), "y": json.RawMessage(`12`),
		"accuracyM": json.RawMessage(`300`),
	})
	// Big jump logs outlier_speed (distance > 10 m, speed > 23.5 m/s).
	nowMs += 300
	host.OnMessage(eng, map[string]json.RawMessage{
		"t": json.RawMessage(`"gps"`), "x": json.RawMessage(`90`), "y": json.RawMessage(`90`),
		"accuracyM": json.RawMessage(`5`),
	})
	if findWorkerState(host.State(), "w1").X != 10 {
		t.Fatal("outlier gps fixes were applied")
	}
	events, _ := room.Host.store.ListEvents(room.Code, 20)
	var errs []string
	for _, ev := range events {
		if ev.Type == "track_error" {
			errs = append(errs, string(ev.Data))
		}
	}
	joined := strings.Join(errs, "|")
	if !strings.Contains(joined, `"outlier_accuracy"`) || !strings.Contains(joined, `"outlier_speed"`) {
		t.Fatalf("track_error events = %v", errs)
	}

	// gps_state logs gps_lost with worker name and does not broadcast.
	host.OnMessage(eng, map[string]json.RawMessage{
		"t": json.RawMessage(`"gps_state"`), "state": json.RawMessage(`"LOST"`), "lastFixSecAgo": json.RawMessage(`7`),
	})
	events, _ = room.Host.store.ListEvents(room.Code, 20)
	foundLost := false
	for _, ev := range events {
		if ev.Type == "gps_lost" {
			var data map[string]any
			_ = json.Unmarshal(ev.Data, &data)
			if data["workerId"] == "w1" && data["workerName"] == "Иван" && data["lastFixSecAgo"] == float64(7) {
				foundLost = true
			}
		}
	}
	if !foundLost {
		t.Fatalf("gps_lost event missing: %+v", events)
	}
	noFrameNow(t, eng)

	// gps_clear clears GPS without ack.
	nowMs += 300
	host.OnMessage(eng, map[string]json.RawMessage{"t": json.RawMessage(`"gps_mode"`), "mode": json.RawMessage(`"synthetic"`)})
	w = findWorkerState(host.State(), "w1")
	if w.GPS != nil || w.GPSState != "" {
		t.Fatalf("gps clear failed: %+v", w)
	}
	noFrameNow(t, eng)

	// ping: engineer gets only a fresh snapshot, no hb.
	host.OnMessage(eng, map[string]json.RawMessage{"t": json.RawMessage(`"ping"`)})
	snap := popFrame(t, eng)
	if msgType(snap) != "snapshot" {
		t.Fatalf("ping frame = %v", snap)
	}
	noFrameNow(t, eng)
}

func TestForceDisconnectReasonsAndNoPreemptedFrame(t *testing.T) {
	opts := testOptions()
	room, _ := parityRoom(t, opts)
	host := room.Host
	eng := fakeClient(RoleEngineer, "w1", "w1", "")
	eng.setIdentity(auth.Claims{Role: RoleEngineer, Login: "w1", WorkerID: "w1", SID: "sid-1", JTI: "jti-1"})
	host.AddClient(eng)
	_ = popFrame(t, eng)
	_ = popFrame(t, eng)

	if n := host.ForceDisconnectSID("sid-1"); n != 1 {
		t.Fatalf("ForceDisconnectSID = %d", n)
	}
	noFrameNow(t, eng)
	select {
	case ci := <-eng.closeReq:
		if ci.code != CloseUnauthorized || ci.reason != "session_revoked" {
			t.Fatalf("sid close = %+v", ci)
		}
	default:
		t.Fatal("session socket not closed")
	}

	eng2 := fakeClient(RoleEngineer, "w1", "w1", "")
	eng2.setIdentity(auth.Claims{Role: RoleEngineer, Login: "w1", WorkerID: "w1", SID: "sid-2", JTI: "jti-2"})
	host.AddClient(eng2)
	_ = popFrame(t, eng2)
	_ = popFrame(t, eng2)
	if n := host.ForceDisconnectJTI("jti-2"); n != 1 {
		t.Fatalf("ForceDisconnectJTI = %d", n)
	}
	select {
	case ci := <-eng2.closeReq:
		if ci.code != CloseUnauthorized || ci.reason != "token_revoked" {
			t.Fatalf("jti close = %+v", ci)
		}
	default:
		t.Fatal("token socket not closed")
	}
	noFrameNow(t, eng2)
}

func TestNormalizationSanitizesFields(t *testing.T) {
	opts := testOptions()
	room, _ := parityRoom(t, opts)
	host := room.Host

	// CANCEL_CALL reason: control chars -> space, trim, cut to 120 chars.
	raw := []byte(`{"type":"CANCEL_CALL","taskId":"T1","reason":"  ложный\u0007 вызов ` + strings.Repeat("я", 300) + `"}`)
	rejected, err := host.ExecuteExternal("disp", RoleDispatcher, raw)
	if rejected != "" || err != nil {
		t.Fatalf("CANCEL_CALL rejected=%q err=%v", rejected, err)
	}
	for _, task := range host.State().ArchivedTasks {
		if task.ID == "T1" {
			if jsLen(task.CancelReason) != 120 || !strings.HasPrefix(task.CancelReason, "ложный  вызов") {
				t.Fatalf("cancelReason = %q (%d)", task.CancelReason, jsLen(task.CancelReason))
			}
		}
	}

	// SET_SHIFT_OPERATOR cleans profile and sets deviceId from client.dev.
	raw = []byte(`{"type":"SET_SHIFT_OPERATOR","profile":{"fullName":"  Иванов\u0007 Алексей  ","shortName":" Иванов А.П. ","tabNo":" 0001 ","role":"DISPATCHER"}}`)
	if rejected, err := host.ExecuteExternal("disp", RoleDispatcher, raw); rejected != "" || err != nil {
		t.Fatalf("SET_SHIFT_OPERATOR rejected=%q err=%v", rejected, err)
	}
	op := host.State().ShiftOperators
	if op == nil || op.Dispatcher == nil {
		t.Fatal("dispatcher operator not stored")
	}
	if op.Dispatcher.FullName != "Иванов  Алексей" || op.Dispatcher.ShortName != "Иванов А.П." || op.Dispatcher.TabNo != "0001" || op.Dispatcher.Role != "DISPATCHER" {
		t.Fatalf("normalized operator = %+v", op.Dispatcher)
	}

	// MCC_FINDING note is cleaned/truncated to 200; FINISH_WORK reference cleaned.
	cmd := normalizeCommandForNode(engine.Command{Type: engine.CmdMCCFinding, Payload: []byte(`{"type":"MCC_FINDING","taskId":"T1","finding":"AOG","note":"  a\u0007 ` + strings.Repeat("b", 300) + `","workerId":"w2"}`)}, "api", RoleEngineer, "w1", 0)
	var pm map[string]any
	_ = json.Unmarshal(cmd.Payload, &pm)
	if pm["workerId"] != "w1" || jsLen(pm["note"].(string)) != 200 || strings.HasPrefix(pm["note"].(string), "a ") == false {
		t.Fatalf("normalized MCC_FINDING = %v", pm)
	}
	cmd = normalizeCommandForNode(engine.Command{Type: engine.CmdFinishWork, Payload: []byte(`{"type":"FINISH_WORK","taskId":"T1","reference":"  R\u0007EF  ","note":" ok\u0007 "}`)}, "api", RoleEngineer, "w1", 0)
	pm = nil
	_ = json.Unmarshal(cmd.Payload, &pm)
	if pm["reference"] != "R EF" || pm["note"] != "ok" {
		t.Fatalf("normalized FINISH_WORK = %v", pm)
	}
}
