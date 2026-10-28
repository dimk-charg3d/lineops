/**
 * ============================================================================
 * СЕТЕВЫЕ МАРШРУТЫ ПРИЛОЖЕНИЯ: СПИСОК СЕРВЕРОВ И АВТОПЕРЕКЛЮЧЕНИЕ
 * ----------------------------------------------------------------------------
 * Приложение добирается до сервера смены по одному из маршрутов:
 *   • прямой адрес (локальная сеть, домен) — как работало всегда;
 *   • узел LineProxy (lineproxy://…) — шифрованный туннель через промежуточный
 *     сервер, когда прямой адрес закрыт или недоступен.
 * Это разные дороги к одному и тому же серверу смены: состояние смены живёт на
 * нём, а не на маршруте, поэтому при сбое одного маршрута запросы и сокет
 * переходят на следующий живой, а вход и токен остаются прежними.
 *
 * Режим «авто»: проверка всех включённых маршрутов, берётся первый живой по
 * порядку списка (порядок = приоритет). Режим «закреплён» — только выбранный.
 * Пока список пуст, всё идёт как раньше, по адресу страницы.
 * ============================================================================
 */
import { LineProxyClient, tunnelFetch, TunnelSocket } from '../lineproxy/client';
import { parseLink, LpError } from '../lineproxy/protocol';

const STORAGE_KEY = 'lineops.net.v1';
const SEEDED_KEY = 'lineops.net.seeded';
const CHECK_TIMEOUT_MS = 2500;

export type EndpointKind = 'direct' | 'lineproxy';

export interface Endpoint {
  id: string;
  name: string;
  kind: EndpointKind;
  enabled: boolean;
  /** direct: базовый адрес сервера смены, например http://192.168.0.5:8091/ */
  url?: string;
  /** lineproxy: ссылка-приглашение (содержит ключ узла, хранится только на этом устройстве) */
  link?: string;
}

export type NetMode = 'auto' | 'pinned';

export interface NetConfig {
  endpoints: Endpoint[];
  mode: NetMode;
  pinnedId: string | null;
}

export interface EndpointStatus {
  state: 'unknown' | 'checking' | 'ok' | 'down';
  ms: number | null;
  /** Что не так, человеческим языком */
  error?: string;
  at: number;
}

/** То, что нужно ServerLink от сокета: поверхность WebSocket */
export interface SocketLike {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

const pageBase = () => (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/');

export const normalizeBase = (raw: string): string => {
  const u = new URL(raw.trim());
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Адрес сервера должен начинаться с http:// или https://');
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  u.hash = '';
  return u.toString();
};

const newId = () => `ep-${Math.random().toString(36).slice(2, 8)}`;

/** Краткое имя для списка: имя из ссылки или адрес узла */
export function describeEndpoint(e: Endpoint): string {
  if (e.kind === 'direct') return e.url ?? '';
  try { const l = parseLink(e.link ?? ''); return `${l.host}:${l.port}${l.tls ? ' · TLS' : ''}`; } catch { return 'ссылка повреждена'; }
}

export class NetManager {
  config: NetConfig = { endpoints: [], mode: 'auto', pinnedId: null };
  private statuses = new Map<string, EndpointStatus>();
  private clients = new Map<string, LineProxyClient>();
  private activeId: string | null = null;
  private listeners = new Set<() => void>();
  private checking: Promise<void> | null = null;

  constructor(private store: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
              private fetchImpl: typeof fetch = (...a) => fetch(...a)) {
    this.load();
  }

  /**
   * Первый запуск: маршруты «из коробки» из ./endpoints.json рядом со страницей (кладётся в APK при
   * сборке). Применяется один раз и только к пустому списку: потом приложение живёт своими настройками.
   */
  async seedDefaults(): Promise<boolean> {
    try {
      if (this.config.endpoints.length > 0 || this.store?.getItem(SEEDED_KEY)) return false;
      const res = await this.fetchImpl(new URL('endpoints.json', pageBase()).toString(), { cache: 'no-store' });
      if (!res.ok) return false;
      const body = await res.json() as { endpoints?: { name?: string; url?: string; link?: string }[]; mode?: NetMode };
      let added = 0;
      for (const d of body.endpoints ?? []) {
        try {
          if (d.link) this.addLink(d.link, d.name); else if (d.url) this.addDirect(d.name ?? '', d.url); else continue;
          added++;
        } catch { /* неверная запись пропускается, остальные добавляются */ }
      }
      this.store?.setItem(SEEDED_KEY, '1');
      if (body.mode === 'pinned') this.setMode('auto'); // закрепление из файла не применяется: автовыбор надёжнее для показа
      return added > 0;
    } catch { return false; }
  }

  // ── Хранение и изменения ───────────────────────────────────────────────────
  private load() {
    try {
      const raw = this.store?.getItem(STORAGE_KEY);
      if (!raw) return;
      const c = JSON.parse(raw) as Partial<NetConfig>;
      if (Array.isArray(c.endpoints)) {
        this.config = {
          endpoints: c.endpoints.filter(e => e && typeof e.id === 'string' && (e.kind === 'direct' || e.kind === 'lineproxy')),
          mode: c.mode === 'pinned' ? 'pinned' : 'auto',
          pinnedId: typeof c.pinnedId === 'string' ? c.pinnedId : null
        };
      }
    } catch { /* повреждённые настройки — как будто их нет */ }
  }

  private save() {
    try { this.store?.setItem(STORAGE_KEY, JSON.stringify(this.config)); } catch { /* без хранилища настройки живут до закрытия */ }
    this.emit();
  }

  private emit() { for (const l of this.listeners) l(); }
  subscribe(l: () => void): () => void { this.listeners.add(l); return () => { this.listeners.delete(l); }; }

  /** Есть ли пользовательские маршруты: иначе всё идёт по адресу страницы, как раньше */
  hasRoutes(): boolean { return this.config.endpoints.some(e => e.enabled); }

  statusOf(id: string): EndpointStatus { return this.statuses.get(id) ?? { state: 'unknown', ms: null, at: 0 }; }
  get active(): Endpoint | null { return this.config.endpoints.find(e => e.id === this.activeId) ?? null; }

  addDirect(name: string, url: string): Endpoint {
    const e: Endpoint = { id: newId(), name: name.trim() || 'Сервер', kind: 'direct', enabled: true, url: normalizeBase(url) };
    this.config = { ...this.config, endpoints: [...this.config.endpoints, e] };
    this.save();
    return e;
  }

  /** Добавить узел по ссылке-приглашению; бросает LpError с понятным текстом */
  addLink(link: string, name?: string): Endpoint {
    const parsed = parseLink(link);
    const e: Endpoint = { id: newId(), name: (name ?? parsed.name).trim() || `Узел ${parsed.host}`, kind: 'lineproxy', enabled: true, link: link.trim() };
    this.config = { ...this.config, endpoints: [...this.config.endpoints, e] };
    this.save();
    return e;
  }

  /** Принять и то и другое: lineproxy://… или http(s)://… */
  addAny(text: string, name?: string): Endpoint {
    const t = text.trim();
    if (t.startsWith('lineproxy://')) return this.addLink(t, name);
    try { return this.addDirect(name ?? '', t); } catch (e) {
      throw e instanceof LpError ? e : new Error('Введите адрес сервера (http://…) или ссылку lineproxy://…');
    }
  }

  update(id: string, patch: Partial<Pick<Endpoint, 'name' | 'enabled'>>) {
    this.config = { ...this.config, endpoints: this.config.endpoints.map(e => (e.id === id ? { ...e, ...patch } : e)) };
    if (patch.enabled === false && this.activeId === id) this.activeId = null;
    this.save();
  }

  remove(id: string) {
    this.clients.get(id)?.close();
    this.clients.delete(id);
    this.statuses.delete(id);
    this.config = { ...this.config, endpoints: this.config.endpoints.filter(e => e.id !== id), pinnedId: this.config.pinnedId === id ? null : this.config.pinnedId };
    if (this.activeId === id) this.activeId = null;
    this.save();
  }

  /** Порядок списка — приоритет: выше значит раньше */
  move(id: string, dir: -1 | 1) {
    const list = [...this.config.endpoints];
    const i = list.findIndex(e => e.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    this.config = { ...this.config, endpoints: list };
    this.save();
  }

  setMode(mode: NetMode, pinnedId: string | null = this.config.pinnedId) {
    this.config = { ...this.config, mode, pinnedId };
    this.activeId = null;
    this.save();
  }

  // ── Проверка и выбор ───────────────────────────────────────────────────────
  private clientOf(e: Endpoint): LineProxyClient {
    let c = this.clients.get(e.id);
    if (!c) {
      c = new LineProxyClient(parseLink(e.link ?? ''), () => this.emit());
      this.clients.set(e.id, c);
    }
    return c;
  }

  private async probe(e: Endpoint): Promise<EndpointStatus> {
    const t0 = Date.now();
    try {
      let ok = false;
      if (e.kind === 'direct') {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), CHECK_TIMEOUT_MS);
        try {
          const res = await this.fetchImpl(new URL('api/health', e.url!).toString(), { signal: ctl.signal, cache: 'no-store' });
          ok = res.ok && (await res.json())?.ok === true;
        } finally { clearTimeout(timer); }
        if (!ok) return { state: 'down', ms: null, error: 'Сервер смены не отвечает по этому адресу', at: Date.now() };
      } else {
        const res = await Promise.race([
          tunnelFetch(this.clientOf(e), '/api/health'),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Узел не ответил вовремя')), CHECK_TIMEOUT_MS + 2000))
        ]);
        ok = res.ok && (await res.json())?.ok === true;
        if (!ok) return { state: 'down', ms: null, error: 'Узел на связи, но сервер смены за ним не отвечает', at: Date.now() };
      }
      return { state: 'ok', ms: Date.now() - t0, at: Date.now() };
    } catch (err) {
      return { state: 'down', ms: null, error: err instanceof Error ? err.message : 'Нет связи', at: Date.now() };
    }
  }

  /** Проверить маршруты (все или один) и выбрать рабочий */
  checkAll(only?: string): Promise<void> {
    if (this.checking && !only) return this.checking;
    const run = (async () => {
      const targets = this.config.endpoints.filter(e => e.enabled && (!only || e.id === only));
      for (const e of targets) this.statuses.set(e.id, { ...this.statusOf(e.id), state: 'checking' });
      this.emit();
      await Promise.all(targets.map(async e => { this.statuses.set(e.id, await this.probe(e)); this.emit(); }));
      this.select();
    })().finally(() => { if (!only) this.checking = null; });
    if (!only) this.checking = run;
    return run;
  }

  /** Авто: первый живой по списку. Закреплён: только он. Живых нет — первый включённый (пусть попробует) */
  private select(): Endpoint | null {
    const on = this.config.endpoints.filter(e => e.enabled);
    let pick: Endpoint | undefined;
    if (this.config.mode === 'pinned' && this.config.pinnedId) pick = on.find(e => e.id === this.config.pinnedId);
    else pick = on.find(e => this.statusOf(e.id).state === 'ok') ?? on[0];
    const id = pick?.id ?? null;
    if (id !== this.activeId) { this.activeId = id; this.emit(); }
    return pick ?? null;
  }

  private async ensureActive(): Promise<Endpoint | null> {
    const cur = this.active;
    if (cur && cur.enabled && this.statusOf(cur.id).state !== 'down') return cur;
    await this.checkAll();
    return this.select();
  }

  /** Отметить маршрут упавшим (запрос не прошёл) — следующий выбор обойдёт его */
  private markDown(e: Endpoint, error: string) {
    this.statuses.set(e.id, { state: 'down', ms: null, error, at: Date.now() });
    if (this.activeId === e.id) this.activeId = null;
    this.emit();
  }

  // ── Запросы и сокеты ───────────────────────────────────────────────────────
  /** fetch к серверу смены: path относительный («api/login»). Без маршрутов — по адресу страницы */
  async fetch(path: string, init?: RequestInit): Promise<Response> {
    if (!this.hasRoutes()) return this.fetchImpl(new URL(path, pageBase()).toString(), init);
    let last: unknown;
    for (let attempt = 0; attempt < Math.min(3, this.config.endpoints.length + 1); attempt++) {
      const e = await this.ensureActive();
      if (!e) break;
      try {
        return e.kind === 'direct'
          ? await this.fetchImpl(new URL(path, e.url!).toString(), init)
          : await tunnelFetch(this.clientOf(e), `/${path}`, init);
      } catch (err) {
        last = err;
        this.markDown(e, err instanceof Error ? err.message : 'Запрос не прошёл');
        if (this.config.mode === 'pinned') break;
      }
    }
    throw last instanceof Error ? last : new Error('Нет доступных маршрутов до сервера');
  }

  /** Сокет к серверу смены по активному маршруту */
  openSocket(directUrl: (base: string) => string): SocketLike {
    const e = this.hasRoutes() ? this.active ?? this.config.endpoints.find(x => x.enabled) ?? null : null;
    if (!e) return new WebSocket(directUrl(pageBase())) as unknown as SocketLike;
    if (e.kind === 'direct') return new WebSocket(directUrl(e.url!)) as unknown as SocketLike;
    return this.clientOf(e).openSocket('/ws') as TunnelSocket;
  }

  /** Сокет не открылся или оборвался — отметить маршрут и пересчитать выбор (ServerLink переподключится сам) */
  reportSocketFailure() {
    const e = this.active;
    if (e) this.markDown(e, 'Сокет не открылся или оборвался');
    void this.checkAll();
  }
}

export const net = new NetManager();
