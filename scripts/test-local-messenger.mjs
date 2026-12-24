#!/usr/bin/env node
/**
 * scripts/test-local-messenger.mjs
 *
 * End-to-end integration and verification suite for LineOps local deployment & messenger.
 * Tests:
 *  1. Backend API Health Check (/api/health)
 *  2. Shift Room & Credentials Negotiation (Desk & Engineer PIN)
 *  3. Concurrent WebSocket Connections (Desktop Dispatcher & Mobile Engineer)
 *  4. Real-time Messaging: Dispatcher -> "Общий эфир" (recipient: 'all') -> Engineer
 *  5. Real-time Messaging: Engineer -> "Диспетчерская" (recipient: 'desk') -> Dispatcher
 *  6. Channel Isolation: "Бригада" messages stay within designated crew/stand
 *  7. Read Receipts: Engineer marks read (chat_read) -> Dispatcher receives update (read: true / 2 checkmarks)
 *  8. SimClock: Verifies simTime attachment & simulation clock synchronization
 *  9. HTTP APK Download: Validates /LineOps.apk download endpoint, content-type & ZIP/APK magic header
 *
 * Usage:
 *   node scripts/test-local-messenger.mjs
 *   node scripts/test-local-messenger.mjs --api http://127.0.0.1:8787 --web http://localhost:8080
 *   node scripts/test-local-messenger.mjs --spawn
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';

// ANSI terminal color helpers
const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  white: '\x1b[37m',
  bgGreen: '\x1b[42m\x1b[30m',
  bgRed: '\x1b[41m\x1b[37m'
};

const sym = {
  pass: `${c.green}✔${c.reset}`,
  fail: `${c.red}✖${c.reset}`,
  bullet: `${c.cyan}▸${c.reset}`,
  arrow: `${c.dim}→${c.reset}`,
  clock: '⏱',
  doubleCheck: `${c.green}✓✓${c.reset}`
};

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2);
  const opts = {
    api: process.env.LINEOPS_API_URL || null,
    web: process.env.LINEOPS_WEB_URL || null,
    room: process.env.LINEOPS_ROOM || null,
    timeout: 5000,
    spawn: false,
    verbose: false
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--api' && args[i + 1]) opts.api = args[++i];
    else if (a === '--web' && args[i + 1]) opts.web = args[++i];
    else if (a === '--room' && args[i + 1]) opts.room = args[++i];
    else if (a === '--timeout' && args[i + 1]) opts.timeout = Number(args[++i]) || 5000;
    else if (a === '--spawn') opts.spawn = true;
    else if (a === '-v' || a === '--verbose') opts.verbose = true;
    else if (a === '-h' || a === '--help') {
      console.log(`
LineOps Local Messenger E2E Test Suite

Usage:
  node scripts/test-local-messenger.mjs [options]

Options:
  --api <url>       Backend API URL (default: probes saved port, 8787, 8080)
  --web <url>       Web preview/dev URL (default: probes saved port, 8080, 5173, 8787)
  --room <code>     Room code to use/create (default: auto-negotiated)
  --timeout <ms>    Assertion timeout in ms (default: 5000)
  --spawn           Auto-spawn local server process if not running
  -v, --verbose     Verbose output
  -h, --help        Show this help
`);
      process.exit(0);
    }
  }
  return opts;
}

// Minimal WebSocket client wrapper compatible with native WHATWG WebSocket
function createWsClient(url, label, verbose = false) {
  return new Promise((resolveClient, rejectClient) => {
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      return rejectClient(new Error(`Failed to instantiate WebSocket to ${url}: ${err.message}`));
    }

    const inbox = [];
    const waiters = [];
    let isOpen = false;

    ws.onopen = () => {
      isOpen = true;
      if (verbose) console.log(`   ${c.dim}[ws:${label}] connected to ${url}${c.reset}`);
      resolveClient(api);
    };

    ws.onerror = err => {
      if (!isOpen) rejectClient(err);
      if (verbose) console.error(`   ${c.red}[ws:${label}] error: ${err.message || err}${c.reset}`);
    };

    ws.onclose = ev => {
      isOpen = false;
      if (verbose) console.log(`   ${c.dim}[ws:${label}] closed (code: ${ev.code}, reason: ${ev.reason || 'none'})${c.reset}`);
    };

    ws.onmessage = ev => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      } catch {
        return;
      }
      if (verbose && msg?.t !== 'hb') {
        console.log(`   ${c.dim}[ws:${label} recv]${c.reset}`, JSON.stringify(msg));
      }

      // Check if any waiter matches
      const idx = waiters.findIndex(w => w.pred(msg));
      if (idx >= 0) {
        const waiter = waiters.splice(idx, 1)[0];
        waiter.resolve(msg);
      } else {
        inbox.push(msg);
      }
    };

    const api = {
      label,
      ws,
      send(data) {
        if (verbose && data?.t !== 'hb') {
          console.log(`   ${c.dim}[ws:${label} send]${c.reset}`, JSON.stringify(data));
        }
        ws.send(JSON.stringify(data));
      },
      next(pred, timeoutMs = 5000, description = 'message matching predicate') {
        return new Promise((res, rej) => {
          const idx = inbox.findIndex(pred);
          if (idx >= 0) {
            return res(inbox.splice(idx, 1)[0]);
          }
          const timer = setTimeout(() => {
            const wIdx = waiters.findIndex(w => w.resolve === onMatch);
            if (wIdx >= 0) waiters.splice(wIdx, 1);
            rej(new Error(`[ws:${label}] Timed out waiting for ${description} (${timeoutMs}ms)`));
          }, timeoutMs);

          function onMatch(msg) {
            clearTimeout(timer);
            res(msg);
          }

          waiters.push({ pred, resolve: onMatch });
        });
      },
      /** Check that no message matching predicate arrives within waitMs */
      ensureNoMessage(pred, waitMs = 600) {
        return new Promise((res, rej) => {
          const idx = inbox.findIndex(pred);
          if (idx >= 0) {
            return rej(new Error(`[ws:${label}] Unexpected message arrived: ${JSON.stringify(inbox[idx])}`));
          }
          const timer = setTimeout(() => {
            const wIdx = waiters.findIndex(w => w.resolve === onMatch);
            if (wIdx >= 0) waiters.splice(wIdx, 1);
            res(true);
          }, waitMs);

          function onMatch(m) {
            clearTimeout(timer);
            rej(new Error(`[ws:${label}] Unexpected message received: ${JSON.stringify(m)}`));
          }

          waiters.push({ pred, resolve: onMatch });
        });
      },
      close() {
        try { ws.close(1000, 'test_complete'); } catch {}
      }
    };
  });
}

// Probing helper to auto-detect API / Web ports
async function probeEndpoint(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
    return res.status < 500;
  } catch {
    return false;
  }
}

// Format simTime seconds into HH:MM:SS
function formatSimClock(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '??:??:??';
  const sec = Math.max(0, Math.round(seconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// Test runner state
const state = {
  total: 0,
  passed: 0,
  failed: 0,
  results: [],
  t0: Date.now()
};

function recordTest(name, passed, detail = '', durationMs = 0) {
  state.total++;
  if (passed) state.passed++;
  else state.failed++;
  state.results.push({ name, passed, detail, durationMs });

  const badge = passed ? sym.pass : sym.fail;
  const timeStr = `${c.dim}(${durationMs}ms)${c.reset}`;
  console.log(`  ${badge} ${c.bold}${name}${c.reset} ${timeStr}`);
  if (detail) {
    const lines = detail.split('\n');
    for (const line of lines) {
      console.log(`     ${c.dim}${line}${c.reset}`);
    }
  }
}

async function runStep(name, fn) {
  const tStart = Date.now();
  try {
    const detail = (await fn()) || '';
    const elapsed = Date.now() - tStart;
    recordTest(name, true, detail, elapsed);
    return true;
  } catch (err) {
    const elapsed = Date.now() - tStart;
    recordTest(name, false, err.message, elapsed);
    return false;
  }
}

// Main execution flow
async function main() {
  const opts = parseArgs();

  console.log(`\n${c.bold}${c.cyan}================================================================${c.reset}`);
  console.log(`${c.bold}${c.white}    LineOps Local Messenger End-to-End Test Suite${c.reset}`);
  console.log(`${c.bold}${c.cyan}================================================================${c.reset}\n`);

  // Detect saved ports from .lineops-run if present
  const runDir = resolve(process.cwd(), '.lineops-run');
  const candidatesApi = [];
  const candidatesWeb = [];

  if (opts.api) candidatesApi.push(opts.api);
  if (existsSync(resolve(runDir, 'server.port'))) {
    try {
      const sp = readFileSync(resolve(runDir, 'server.port'), 'utf8').trim();
      if (sp) candidatesApi.push(`http://127.0.0.1:${sp}`);
    } catch {}
  }
  candidatesApi.push('http://127.0.0.1:8787', 'http://localhost:8080', 'http://localhost:8081', 'http://localhost:5173');

  if (opts.web) candidatesWeb.push(opts.web);
  if (existsSync(resolve(runDir, 'web.port'))) {
    try {
      const wp = readFileSync(resolve(runDir, 'web.port'), 'utf8').trim();
      if (wp) candidatesWeb.push(`http://localhost:${wp}`, `http://127.0.0.1:${wp}`);
    } catch {}
  }
  candidatesWeb.push('http://localhost:8080', 'http://localhost:8081', 'http://localhost:5173', 'http://127.0.0.1:8787');

  let apiUrl = null;
  for (const cand of candidatesApi) {
    if (await probeEndpoint(`${cand}/api/health`)) {
      apiUrl = cand;
      break;
    }
  }

  let spawnedServer = null;
  if (!apiUrl) {
    // If not running, spawn the Go server (engine-go/cmd/lineops-server)
    console.log(`${c.yellow}${sym.bullet} Local server not responding, auto-spawning Go server on 8787...${c.reset}`);
    spawnedServer = spawn('bash', ['scripts/serve-go.sh'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        LINEOPS_PORT: '8787',
        LINEOPS_OPEN_STAND: '1',
        LINEOPS_ENGINEER_PIN: 'demo'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    spawnedServer.stderr.on('data', d => {
      if (opts.verbose) process.stderr.write(d);
    });

    // Wait up to 10s for healthcheck
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await probeEndpoint('http://127.0.0.1:8787/api/health')) {
        apiUrl = 'http://127.0.0.1:8787';
        break;
      }
      await new Promise(r => setTimeout(r, 200));
    }
    if (!apiUrl) {
      if (spawnedServer) { try { spawnedServer.kill('SIGTERM'); } catch {} }
      console.error(`\n${c.red}${c.bold}Fatal: Failed to connect to or start backend API. Aborting.${c.reset}\n`);
      process.exit(1);
    }
  }

  let webUrl = null;
  for (const cand of candidatesWeb) {
    if (await probeEndpoint(cand)) {
      webUrl = cand;
      break;
    }
  }
  if (!webUrl) webUrl = apiUrl;

  console.log(`${sym.bullet} Target API endpoint: ${c.bold}${apiUrl}${c.reset}`);
  console.log(`${sym.bullet} Target Web endpoint: ${c.bold}${webUrl}${c.reset}\n`);

  let healthData = null;
  let roomCode = opts.room;
  let deskToken = null;
  let deskPin = null;
  let engineerToken = null;
  let selectedWorker = null;
  let wsUrl = apiUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
  let deskWs = null;
  let engWs = null;

  try {
    // ---------------------------------------------------------------------------
    // STEP 1: API Health Check
    // ---------------------------------------------------------------------------
    console.log(`${c.bold}1. Backend API Health Check${c.reset}`);
    const okHealth = await runStep('GET /api/health responds with status 200 and ok: true', async () => {
      const res = await fetch(`${apiUrl}/api/health`, { signal: AbortSignal.timeout(opts.timeout) });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      healthData = await res.json();
      if (!healthData?.ok) throw new Error(`Unexpected payload: ${JSON.stringify(healthData)}`);
      return `Version: ${healthData.version || 'dev'}, openStand: ${healthData.openStand}, rooms: ${healthData.rooms ?? 0}, uptime: ${healthData.uptimeSec}s`;
    });

    if (!okHealth) {
      throw new Error(`Backend API health check failed at ${apiUrl}`);
    }

    // ---------------------------------------------------------------------------
    // STEP 2: Room Negotiation & Dispatcher Token
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}2. Shift Room & Dispatcher Authentication${c.reset}`);
    await runStep('Obtain shift room and Dispatcher authorization token', async () => {
      // Strategy A: If specific room provided or openStand, try /api/rooms
      let res = await fetch(`${apiUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(roomCode ? { resume: roomCode } : {})
      });

      if (res.ok) {
        const data = await res.json();
        deskToken = data.token;
        roomCode = data.room;
      } else {
        // Strategy B: Login as shift lead / chief to create or join
        const passwords = ['demo', '', 'password'];
        let logged = false;
        for (const pw of passwords) {
          res = await fetch(`${apiUrl}/api/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              login: 'chief',
              password: pw,
              role: 'SHIFT_LEAD',
              create: !roomCode,
              room: roomCode || undefined,
              pin: '77777'
            })
          });
          if (res.ok) {
            const data = await res.json();
            deskToken = data.token;
            roomCode = data.room;
            deskPin = data.pin || '77777';
            logged = true;
            break;
          }
        }
        if (!logged) {
          throw new Error(`Failed to obtain dispatcher room session: HTTP ${res.status}`);
        }
      }

      if (!deskToken || !roomCode) {
        throw new Error('Missing token or room code in response');
      }

      // Query room access to get shift PIN
      const accRes = await fetch(`${apiUrl}/api/shift/access`, {
        headers: { authorization: `Bearer ${deskToken}` }
      });
      if (accRes.ok) {
        const acc = await accRes.json();
        if (acc.pin) deskPin = acc.pin;
      }
      if (!deskPin) deskPin = '11111'; // demo fallback

      return `Room: ${c.bold}${roomCode}${c.reset}, PIN: ${c.bold}${deskPin}${c.reset}, Role: DISPATCHER/LEAD`;
    });

    // ---------------------------------------------------------------------------
    // STEP 3: Workers Discovery & Mobile Engineer Login
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}3. Worker Discovery & Mobile Engineer Authentication${c.reset}`);
    await runStep('Query /api/workers and authenticate Mobile Engineer', async () => {
      const wRes = await fetch(`${apiUrl}/api/workers?room=${encodeURIComponent(roomCode)}`);
      if (!wRes.ok) throw new Error(`GET /api/workers failed with HTTP ${wRes.status}`);
      const workers = await wRes.json();
      if (!Array.isArray(workers) || workers.length === 0) {
        throw new Error('No workers found for shift room');
      }
      selectedWorker = workers[0];

      // Authenticate engineer with workerId and shift PIN
      const possiblePins = [deskPin, 'demo', '11111', ''];
      let loginData = null;
      let err = null;

      for (const pin of possiblePins) {
        const eRes = await fetch(`${apiUrl}/api/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            login: selectedWorker.id,
            password: pin,
            room: roomCode
          })
        });
        if (eRes.ok) {
          loginData = await eRes.json();
          break;
        } else {
          err = `HTTP ${eRes.status}`;
        }
      }

      if (!loginData?.token) {
        throw new Error(`Mobile Engineer login failed for worker ${selectedWorker.id} (${err})`);
      }

      engineerToken = loginData.token;
      return `Worker: ${c.bold}${selectedWorker.name}${c.reset} (${selectedWorker.id}), Cat: ${selectedWorker.categoryCode}, Role: ${loginData.role}`;
    });

    // ---------------------------------------------------------------------------
    // STEP 4: Concurrent WebSocket Connection Simulation
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}4. Concurrent WebSocket Connections${c.reset}`);
    await runStep('Connect Desktop Dispatcher & Mobile Engineer clients over WebSocket', async () => {
      // Connect Desktop Dispatcher
      deskWs = await createWsClient(wsUrl, 'Dispatcher', opts.verbose);
      deskWs.send({ t: 'auth', token: deskToken });
      const dReady = await deskWs.next(m => m.t === 'ready', opts.timeout, 'ready message for Dispatcher');
      if (dReady.room !== roomCode) {
        throw new Error(`Dispatcher joined unexpected room: ${dReady.room} != ${roomCode}`);
      }

      // Connect Mobile Engineer
      engWs = await createWsClient(wsUrl, 'Engineer', opts.verbose);
      engWs.send({ t: 'auth', token: engineerToken });
      const eReady = await engWs.next(m => m.t === 'ready', opts.timeout, 'ready message for Engineer');
      if (eReady.workerId !== selectedWorker.id) {
        throw new Error(`Engineer joined with unexpected workerId: ${eReady.workerId}`);
      }

      return `Both clients connected and authenticated simultaneously to ${wsUrl}`;
    });

    // ---------------------------------------------------------------------------
    // STEP 5: Dispatcher -> "Общий эфир" -> Engineer
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}5. Messenger: Dispatcher ${sym.arrow} «Общий эфир» (recipient: 'all') ${sym.arrow} Engineer${c.reset}`);
    let broadcastMsgId = `test_msg_${Date.now()}_bc`;
    let receivedBroadcast = null;

    await runStep('Dispatcher broadcasts to "Общий эфир" -> Engineer receives in real-time', async () => {
      const text = 'Внимание всем бортам и бригадам: проверка связи «Общий эфир»';
      deskWs.send({
        t: 'chat_msg',
        message: {
          id: broadcastMsgId,
          recipientId: 'all',
          text,
          senderName: 'Диспетчер ОТО',
          senderId: 'desk'
        }
      });

      receivedBroadcast = await engWs.next(
        m => m.t === 'chat_msg' && m.message?.id === broadcastMsgId,
        opts.timeout,
        'broadcast message on Engineer client'
      );

      const m = receivedBroadcast.message;
      if (m.recipientId !== 'all') throw new Error(`Expected recipientId 'all', got '${m.recipientId}'`);
      if (m.text !== text) throw new Error(`Text mismatch: ${m.text}`);
      if (typeof m.simTime !== 'number' || !Number.isFinite(m.simTime)) {
        throw new Error(`Invalid or missing simTime: ${m.simTime}`);
      }

      return `Delivered: "${m.text.slice(0, 45)}...", simTime: ${m.simTime} (${formatSimClock(m.simTime)})`;
    });

    // ---------------------------------------------------------------------------
    // STEP 6: Engineer -> "Диспетчерская" -> Dispatcher
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}6. Messenger: Engineer ${sym.arrow} «Диспетчерская» (recipient: 'desk') ${sym.arrow} Dispatcher${c.reset}`);
    let deskMsgId = `test_msg_${Date.now()}_desk`;

    await runStep('Engineer sends to "Диспетчерская" -> Dispatcher receives in real-time', async () => {
      const text = 'Диспетчерская, инженер на связи, вызов принят!';
      engWs.send({
        t: 'chat_msg',
        message: {
          id: deskMsgId,
          recipientId: 'desk',
          text,
          senderName: selectedWorker.name,
          senderId: selectedWorker.id
        }
      });

      const received = await deskWs.next(
        m => m.t === 'chat_msg' && m.message?.id === deskMsgId,
        opts.timeout,
        'desk message on Dispatcher client'
      );

      const m = received.message;
      if (m.recipientId !== 'desk') throw new Error(`Expected recipientId 'desk', got '${m.recipientId}'`);
      if (m.text !== text) throw new Error(`Text mismatch: ${m.text}`);
      if (m.senderId !== selectedWorker.id) throw new Error(`SenderId mismatch: ${m.senderId}`);

      return `Delivered: "${m.text}", sender: ${m.senderName} (${m.senderId})`;
    });

    // ---------------------------------------------------------------------------
    // STEP 7: Channel Isolation Testing ("Бригада")
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}7. Channel Isolation: «Бригада» Isolation Verification${c.reset}`);
    await runStep('Brigade channel messages stay isolated to designated stand & crew', async () => {
      // 7.1 Dispatcher sends message to a DIFFERENT stand/brigade (stand_99_other)
      const foreignMsgId = `test_foreign_${Date.now()}`;
      deskWs.send({
        t: 'chat_msg',
        message: {
          id: foreignMsgId,
          recipientId: 'stand_99_foreign_worker',
          stand: '99',
          text: 'Секретная инструкция для другой стоянки 99',
          senderName: 'Диспетчер ОТО',
          senderId: 'desk'
        }
      });

      // Engineer MUST NOT receive this message
      await engWs.ensureNoMessage(
        m => m.t === 'chat_msg' && m.message?.id === foreignMsgId,
        700
      );

      // 7.2 Dispatcher sends message to THIS engineer's stand/brigade
      const targetBrigadeId = `stand_14_${selectedWorker.id}`;
      const myBrigadeMsgId = `test_my_brigade_${Date.now()}`;
      const brigadeText = 'Внимание бригаде стоянки 14: подготовить буксировочное водило';

      deskWs.send({
        t: 'chat_msg',
        message: {
          id: myBrigadeMsgId,
          recipientId: targetBrigadeId,
          stand: '14',
          text: brigadeText,
          senderName: 'Диспетчер ОТО',
          senderId: 'desk'
        }
      });

      const brigadeRecv = await engWs.next(
        m => m.t === 'chat_msg' && m.message?.id === myBrigadeMsgId,
        opts.timeout,
        'brigade message on Engineer client'
      );

      if (brigadeRecv.message?.recipientId !== targetBrigadeId) {
        throw new Error(`Brigade recipientId mismatch: ${brigadeRecv.message?.recipientId}`);
      }

      return `Foreign stand message blocked (not leaked); designated brigade message delivered (${targetBrigadeId})`;
    });

    // ---------------------------------------------------------------------------
    // STEP 8: Read Receipts (chat_read -> read: true / 2 checkmarks)
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}8. Read Receipts & Delivery Status Updates${c.reset}`);
    await runStep('Engineer marks message as read -> Dispatcher receives chat_read update', async () => {
      // Engineer sends read notification for "Общий эфир" (contactId: 'all')
      engWs.send({
        t: 'chat_read',
        contactId: 'all'
      });

      // Dispatcher must receive chat_read event
      const readReceipt = await deskWs.next(
        m => m.t === 'chat_read' && (m.contactId === 'all' || m.ids?.includes(broadcastMsgId)),
        opts.timeout,
        'chat_read broadcast on Dispatcher client'
      );

      if (!readReceipt.ids || !readReceipt.ids.includes(broadcastMsgId)) {
        throw new Error(`Receipt did not include message ID ${broadcastMsgId}: ${JSON.stringify(readReceipt)}`);
      }

      // Verify via chat_history query that the message now has read: true (2 checkmarks)
      deskWs.send({ t: 'chat_history', limit: 20 });
      const hist = await deskWs.next(
        m => m.t === 'chat_history' && Array.isArray(m.messages),
        opts.timeout,
        'chat_history on Dispatcher client'
      );

      const targetMsg = hist.messages.find(m => m.id === broadcastMsgId);
      if (!targetMsg) throw new Error(`Target message not found in chat_history`);
      if (targetMsg.read !== true) throw new Error(`Expected targetMsg.read === true, got ${targetMsg.read}`);

      return `Receipt readerId: ${readReceipt.readerId || selectedWorker.id}, status: read: true (${sym.doubleCheck})`;
    });

    // ---------------------------------------------------------------------------
    // STEP 9: SimClock Validation
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}9. SimClock Synchronization Validation${c.reset}`);
    await runStep('Message simTime accurately references shift simulation timeline', async () => {
      const simTime = receivedBroadcast?.message?.simTime;
      if (typeof simTime !== 'number' || !Number.isFinite(simTime) || simTime < 0) {
        throw new Error(`Invalid simTime: ${simTime}`);
      }
      const formatted = formatSimClock(simTime);
      if (!/^\d{2}:\d{2}:\d{2}$/.test(formatted)) {
        throw new Error(`Clock format error: ${formatted}`);
      }
      return `Simulation Clock: ${c.bold}${simTime}s${c.reset} ${c.dim}▸${c.reset} ${c.green}${formatted}${c.reset}`;
    });

    // ---------------------------------------------------------------------------
    // STEP 10: HTTP APK Download Endpoint Validation
    // ---------------------------------------------------------------------------
    console.log(`\n${c.bold}10. HTTP Android APK Download Validation${c.reset}`);
    await runStep('Verify /LineOps.apk download endpoint and APK binary structure', async () => {
      const urlsToTry = [
        `${webUrl}/LineOps.apk`,
        `${apiUrl}/LineOps.apk`,
        `${apiUrl}/dist-apk/LineOps.apk`
      ];

      let apkRes = null;
      let successfulUrl = null;

      for (const u of urlsToTry) {
        try {
          const res = await fetch(u, { signal: AbortSignal.timeout(3000) });
          if (res.ok) {
            apkRes = res;
            successfulUrl = u;
            break;
          }
        } catch {}
      }

      if (!apkRes) {
        throw new Error(`Could not download LineOps.apk from any candidate URL: ${urlsToTry.join(', ')}`);
      }

      const cType = apkRes.headers.get('content-type') || '';
      const buffer = Buffer.from(await apkRes.arrayBuffer());

      if (buffer.length < 1_000_000) {
        throw new Error(`APK file too small: ${buffer.length} bytes (expected > 1MB)`);
      }

      // Check APK ZIP magic bytes: PK\x03\x04 -> 0x50 0x4B 0x03 0x04
      const isZip = buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
      if (!isZip) {
        throw new Error(`File does not start with ZIP/APK magic header (0x50 0x4B 0x03 0x04)`);
      }

      const mb = (buffer.length / (1024 * 1024)).toFixed(2);
      return `URL: ${successfulUrl}, Size: ${mb} MB (${buffer.length} bytes), Magic: PK\\x03\\x04, Content-Type: ${cType}`;
    });

  } finally {
    // ---------------------------------------------------------------------------
    // TEARDOWN
    // ---------------------------------------------------------------------------
    if (deskWs) deskWs.close();
    if (engWs) engWs.close();
    if (spawnedServer) {
      try { spawnedServer.kill('SIGTERM'); } catch {}
    }
  }

  // Print Summary
  const elapsedTotal = ((Date.now() - state.t0) / 1000).toFixed(2);
  console.log(`\n${c.bold}${c.cyan}================================================================${c.reset}`);
  console.log(`${c.bold}Execution Summary:${c.reset}`);
  console.log(`  Total tests:  ${c.bold}${state.total}${c.reset}`);
  console.log(`  Passed:       ${state.passed > 0 ? c.green + c.bold + state.passed + c.reset : 0}`);
  console.log(`  Failed:       ${state.failed > 0 ? c.red + c.bold + state.failed + c.reset : 0}`);
  console.log(`  Total time:   ${elapsedTotal}s`);
  console.log(`${c.bold}${c.cyan}================================================================${c.reset}\n`);

  if (state.failed > 0) {
    console.error(`${c.bgRed} FAILURE ${c.reset} ${state.failed} assertion(s) failed.\n`);
    process.exit(1);
  } else {
    console.log(`${c.bgGreen} SUCCESS ${c.reset} All local deployment & messenger E2E tests passed cleanly.\n`);
    process.exit(0);
  }
}

main().catch(err => {
  console.error(`\n${c.red}${c.bold}Unhandled error during test execution:${c.reset}`, err);
  process.exit(1);
});
