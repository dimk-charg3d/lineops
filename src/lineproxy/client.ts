/**
 * ============================================================================
 * LINEPROXY: КЛИЕНТ ТУННЕЛЯ (БРАУЗЕР, WEBVIEW, NODE)
 * ----------------------------------------------------------------------------
 * Один WebSocket до узла (`ws(s)://host:port/lp`), поверх него рукопожатие и
 * шифрованные записи (protocol.ts). Внутри туннеля — потоки: каждый HTTP-запрос
 * и каждый WebSocket приложения получают свой номер. Снаружи это выглядит как
 * обычные `fetch` и `WebSocket`: страница и ServerLink не знают, что между ними
 * и сервером смены стоит узел.
 *
 * Туннель поднимается лениво (при первом запросе) и сам переподнимается: при
 * обрыве все ожидающие запросы получают ошибку, сокеты — закрытие с кодом 1006,
 * ServerLink переподключается обычным путём и снова проходит через ready().
 * ============================================================================
 */
import {
  RelayLink, Session, REC, MSG, encodeMsg, decodeMsg, startClient, LpError
} from './protocol';

const CONNECT_TIMEOUT_MS = 6000;
const REQUEST_TIMEOUT_MS = 15_000;
const PING_MS = 15_000;
const DEAD_MS = 30_000;

export type TunnelState = 'idle' | 'connecting' | 'ready' | 'closed';

export interface TunnelResponse { status: number; headers: Record<string, string>; body: Uint8Array }

const te = new TextEncoder();
const td = new TextDecoder();

/** Адрес сокета узла */
export const relayUrl = (l: Pick<RelayLink, 'host' | 'port' | 'tls' | 'path'>) => `${l.tls ? 'wss' : 'ws'}://${l.host.includes(':') ? `[${l.host}]` : l.host}:${l.port}${l.path ?? '/lp'}`;

/** Похоже на WebSocket настолько, чтобы ServerLink не заметил разницы */
export class TunnelSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  /** @internal */ _sid = 0;
  constructor(private owner: LineProxyClient, private path: string) {}

  /** @internal вызывается клиентом после WS_OPENED */
  _opened() { this.readyState = 1; this.onopen?.(); }
  /** @internal */
  _text(s: string) { this.onmessage?.({ data: s }); }
  /** @internal */
  _closed(code: number) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }
  send(data: string) { if (this.readyState === 1) this.owner._sendSocket(this, data); }
  close() {
    if (this.readyState === 3) return;
    this.owner._closeSocket(this);
    this._closed(1000);
  }
  /** @internal */
  _path() { return this.path; }
}

interface Pending {
  resolve: (r: TunnelResponse) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class LineProxyClient {
  state: TunnelState = 'idle';
  /** Последняя измеренная задержка до узла, мс */
  rttMs: number | null = null;

  private ws: WebSocket | null = null;
  private session: Session | null = null;
  private connecting: Promise<void> | null = null;
  private nextSid = 1;
  private pending = new Map<number, Pending>();
  private sockets = new Map<number, TunnelSocket>();
  private lastSeen = 0;
  private pingAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private connectAttempts = 0;
  private lastConnectFailure = 0;
  private backoffDelay = 0;

  constructor(readonly link: RelayLink, private onState?: (s: TunnelState) => void) {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline);
      window.addEventListener('offline', this.onOffline);
    }
  }

  private setState(s: TunnelState) { if (this.state !== s) { this.state = s; this.onState?.(s); } }

  private scheduleBackoff() {
    this.lastConnectFailure = Date.now();
    const maxBackoff = 10_000;
    const baseBackoff = 1000;
    const ceiling = Math.min(maxBackoff, baseBackoff * (2 ** Math.min(this.connectAttempts++, 10)));
    // Full Jitter (AWS): равномерный джиттер 0..ceiling для исключения лавины подключений
    this.backoffDelay = Math.floor(Math.random() * ceiling);
  }

  resetBackoff(): void {
    this.connectAttempts = 0;
    this.backoffDelay = 0;
    this.lastConnectFailure = 0;
  }

  /** Туннель готов; при необходимости поднимает его с учетом Full Jitter бэкоффа. Бросает LpError с понятным текстом */
  async ready(): Promise<void> {
    if (this.state === 'ready' && this.ws?.readyState === 1) return;
    if (this.connecting) return this.connecting;

    const waitMs = (this.lastConnectFailure + this.backoffDelay) - Date.now();
    if (waitMs > 0) {
      await new Promise(r => setTimeout(r, waitMs));
      if (this.state === 'ready' && this.ws?.readyState === 1) return;
      if (this.connecting) return this.connecting;
    }

    this.connecting = this.connect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private connect(): Promise<void> {
    this.setState('connecting');
    return new Promise<void>((resolve, reject) => {
      let ws: WebSocket;
      try { ws = new WebSocket(relayUrl(this.link)); } catch { this.setState('closed'); reject(new LpError('bad_hello', 'Не удалось открыть соединение с узлом')); return; }
      ws.binaryType = 'arraybuffer';
      const hs = startClient(this.link.key);
      let settled = false;
      const fail = (msg: string) => {
        if (settled) return;
        settled = true;
        this.scheduleBackoff();
        clearTimeout(timer);
        try { ws.close(); } catch { /* закрыт */ }
        this.setState('closed');
        reject(new LpError('bad_hello', msg));
      };
      const timer = setTimeout(() => fail('Узел не отвечает: проверьте адрес, порт и ключ'), CONNECT_TIMEOUT_MS);
      ws.onopen = () => ws.send(hs.hello);
      ws.onerror = () => fail('Нет связи с узлом: проверьте адрес, порт и ключ');
      ws.onclose = () => { if (!settled) fail('Узел закрыл соединение: проверьте адрес, порт и ключ'); else this.dropped(ws); };
      ws.onmessage = ev => {
        const data = new Uint8Array(ev.data as ArrayBuffer);
        if (!settled) {
          // первый кадр — ответ на HELLO
          try {
            this.session = hs.finish(data);
          } catch (e) { fail(e instanceof LpError && e.code === 'bad_tag' ? 'Узел не подтвердил ключ' : 'Некорректный ответ узла'); return; }
          this.ws = ws;
          ws.send(this.session.seal(REC.FIN, te.encode('lineproxy')));
          settled = true;
          this.connectAttempts = 0;
          this.backoffDelay = 0;
          clearTimeout(timer);
          this.lastSeen = Date.now();
          this.timer = setInterval(() => this.watch(), 5000);
          this.setState('ready');
          void this.ping();
          resolve();
          return;
        }
        this.onFrame(data);
      };
    });
  }

  private watch() {
    const now = Date.now();
    if (now - this.lastSeen > DEAD_MS) {
      if (this.ws) {
        const dead = this.ws;
        this.dropped(dead);
        try { dead.close(); } catch { /* закрыт */ }
      }
      return;
    }
    if (now - this.pingAt > PING_MS) void this.ping();
  }

  private ping() {
    this.pingAt = Date.now();
    this.sealSend(REC.PING, new Uint8Array(0));
  }

  private sealSend(type: number, payload: Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== 1 || !this.session) return false;
    this.ws.send(this.session.seal(type, payload));
    return true;
  }

  private onFrame(data: Uint8Array) {
    if (!this.session) return;
    let rec;
    try { rec = this.session.open(data); } catch { this.ws?.close(); return; }
    this.lastSeen = Date.now();
    if (rec.type === REC.PING) { this.sealSend(REC.PONG, new Uint8Array(0)); return; }
    if (rec.type === REC.PONG) { this.rttMs = Date.now() - this.pingAt; return; }
    if (rec.type !== REC.DATA) return;
    let msg;
    try { msg = decodeMsg(rec.payload); } catch { this.ws?.close(); return; }
    switch (msg.kind) {
      case MSG.RES: {
        const p = this.pending.get(msg.sid);
        if (!p) return;
        this.pending.delete(msg.sid); clearTimeout(p.timer);
        const m = msg.meta as { s?: number; h?: Record<string, string> } | null;
        p.resolve({ status: Number(m?.s ?? 502), headers: m?.h ?? {}, body: msg.body });
        return;
      }
      case MSG.ERR: {
        const p = this.pending.get(msg.sid);
        const text = String((msg.meta as { message?: string } | null)?.message ?? 'Ошибка узла');
        if (p) { this.pending.delete(msg.sid); clearTimeout(p.timer); p.reject(new Error(text)); return; }
        const s = this.sockets.get(msg.sid);
        if (s) { this.sockets.delete(msg.sid); s.onerror?.(); s._closed(1011); }
        return;
      }
      case MSG.WS_OPENED: this.sockets.get(msg.sid)?._opened(); return;
      case MSG.WS_TEXT: this.sockets.get(msg.sid)?._text(td.decode(msg.body)); return;
      case MSG.WS_CLOSE: {
        const s = this.sockets.get(msg.sid);
        if (s) { this.sockets.delete(msg.sid); s._closed(Number((msg.meta as { code?: number } | null)?.code ?? 1006)); }
        return;
      }
      default: return;
    }
  }

  /** Туннель оборвался: ожидающие запросы падают, сокеты закрываются с 1006 */
  private dropped(ws: WebSocket) {
    if (this.ws !== ws) return;
    this.scheduleBackoff();
    this.ws = null; this.session = null;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.setState('closed');
    for (const [sid, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('Связь с узлом оборвалась')); this.pending.delete(sid); }
    for (const [sid, s] of this.sockets) { this.sockets.delete(sid); s._closed(1006); }
  }

  /** Восстановление связи (переключение LTE/Wi-Fi): сброс ожидания с джиттером */
  private onOnline = () => {
    if (this.ws && this.state !== 'ready') {
      const dead = this.ws;
      this.dropped(dead);
      try { dead.close(); } catch { /* закрыт */ }
    }
    this.connectAttempts = 0;
    this.lastConnectFailure = Date.now();
    this.backoffDelay = Math.floor(Math.random() * 800);
  };

  /** Потеря сети: немедленное закрытие half-open сокетов */
  private onOffline = () => {
    if (this.ws) {
      const dead = this.ws;
      this.dropped(dead);
      try { dead.close(); } catch { /* закрыт */ }
    }
  };

  /** HTTP-запрос к серверу смены через узел */
  async request(method: string, path: string, headers: Record<string, string> = {}, body?: Uint8Array): Promise<TunnelResponse> {
    await this.ready();
    return new Promise<TunnelResponse>((resolve, reject) => {
      const sid = this.nextSid++;
      const timer = setTimeout(() => { this.pending.delete(sid); reject(new Error('Сервер смены не ответил вовремя')); }, REQUEST_TIMEOUT_MS);
      this.pending.set(sid, { resolve, reject, timer });
      const ok = this.sealSend(REC.DATA, encodeMsg({ kind: MSG.REQ, sid, meta: { m: method, p: path, h: headers }, body }));
      if (!ok) { clearTimeout(timer); this.pending.delete(sid); reject(new Error('Связь с узлом оборвалась')); }
    });
  }

  /** WebSocket к серверу смены через узел */
  openSocket(path = '/ws'): TunnelSocket {
    const s = new TunnelSocket(this, path);
    void this.ready().then(() => {
      if (s.readyState === 3) return;
      s._sid = this.nextSid++;
      this.sockets.set(s._sid, s);
      if (!this.sealSend(REC.DATA, encodeMsg({ kind: MSG.WS_OPEN, sid: s._sid, meta: { p: path } }))) { this.sockets.delete(s._sid); s.onerror?.(); s._closed(1006); }
    }).catch(() => { s.onerror?.(); s._closed(1006); });
    return s;
  }

  /** @internal */ _sendSocket(s: TunnelSocket, text: string) {
    this.sealSend(REC.DATA, encodeMsg({ kind: MSG.WS_TEXT, sid: s._sid, body: te.encode(text) }));
  }
  /** @internal */ _closeSocket(s: TunnelSocket) {
    if (this.sockets.delete(s._sid)) this.sealSend(REC.DATA, encodeMsg({ kind: MSG.WS_CLOSE, sid: s._sid }));
  }

  close() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('offline', this.onOffline);
    }
    if (this.ws) { this.sealSend(REC.BYE, new Uint8Array(0)); try { this.ws.close(); } catch { /* закрыт */ } }
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

/** fetch через туннель: тот же Response, что и у обычного fetch */
export async function tunnelFetch(client: LineProxyClient, path: string, init: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
  let body: Uint8Array | undefined;
  if (typeof init.body === 'string') body = te.encode(init.body);
  else if (init.body instanceof ArrayBuffer) body = new Uint8Array(init.body);
  else if (init.body instanceof Uint8Array) body = init.body;
  const r = await client.request((init.method ?? 'GET').toUpperCase(), path, headers, body);
  const noBody = r.status === 204 || r.status === 304;
  return new Response(noBody ? null : new Blob([r.body as BlobPart]), { status: r.status, headers: r.headers });
}

