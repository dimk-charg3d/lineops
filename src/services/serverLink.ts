/**
 * ============================================================================
 * СВЯЗЬ С СЕРВЕРОМ LINEOPS (SERVER LINK)
 * ----------------------------------------------------------------------------
 * Сервер необязателен: статическая сборка работает и без него (мост между
 * вкладками одного браузера). Если по адресу `api/health` отвечает сервер,
 * появляются вход по паролю, серверные роли, журнал смены и доставка вызовов
 * на телефоны инженеров.
 *
 * Адреса строятся от адреса страницы, поэтому сайт работает и в корне, и под
 * префиксом (`/lineops/`); в разработке запросы проксирует Vite.
 * ============================================================================
 */

import type { AirfieldMode, AirportElement, AirportConnection } from '../types';
import { deviceInfo } from './device';
import { net, type SocketLike } from './net';

export type ServerRole = 'DISPATCHER' | 'SHIFT_LEAD' | 'ENGINEER';

export interface Session {
  /** JWT для работы (12 ч у диспетчерской, 8 ч у инженера) */
  token: string;
  /** Одноразовый JWT продления (30 дней у диспетчерской): по нему вход продлевается сам, не вылетая */
  refreshToken?: string;
  role: ServerRole;
  login: string;
  workerId?: string | null;
  /** Код смены (симуляции) на сервере: K7Q2. У каждой вкладки диспетчерской своя */
  room?: string;
  /** Смена начата как продолжение прошлой: открыта идущая (live) или поднята из архива (archive) */
  resumed?: 'live' | 'archive';
  /** Код прошлой смены, которую продолжили */
  resumedFrom?: string;
  /** Отпечаток этого устройства на сервере (#7F3A) и его описание */
  dev?: string;
  devName?: string;
}

export interface ServerHealth {
  ok: true;
  /** Диспетчерская ведёт смену прямо сейчас */
  host: boolean;
  engineers: number;
  /** Тестовый стенд: диспетчерская входит без пароля и подключается сама */
  openStand?: boolean;
  /** Можно завести свою учётную запись (POST api/register) */
  registration?: boolean;
  /** Открытых смен и предел */
  rooms?: number;
  maxRooms?: number;
}

export interface WorkerOption {
  id: string;
  name: string;
  categoryCode: string;
}

const SESSION_KEY = 'lineops.session';

const pageBase = (): string => (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/');

export function apiUrl(path: string, base: string = pageBase()): string {
  return new URL(path, base).toString();
}

/**
 * Запрос к серверу смены. С явным base — прямо по нему, как раньше; без него — по маршруту из
 * настроек приложения (прямой адрес или узел LineProxy) с переключением при сбое
 */
export function apiFetch(path: string, base: string | undefined, init?: RequestInit): Promise<Response> {
  return base ? fetch(apiUrl(path, base), init) : net.fetch(path, init);
}

export function wsUrl(base: string = pageBase()): string {
  const u = new URL('ws', base);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.hash = '';
  return u.toString();
}

/** Ответ сервера или null: сервера нет, он не отвечает, либо вместо него отдаётся статическая страница.
 * Ждём до 6 с: через VPN и мобильную сеть одно TLS-рукопожатие бывает дольше 4 с */
export async function probeServer(base?: string, timeoutMs = 6000): Promise<ServerHealth | null> {
  const page = pageBase();
  const pageUrl = new URL(base ?? page);
  // 1. Если открыта веб-страница по http/https (не file:), сначала проверяем прямой сервер по адресу страницы
  if (pageUrl.protocol === 'http:' || pageUrl.protocol === 'https:') {
    const directCtl = new AbortController();
    const directTimer = setTimeout(() => directCtl.abort(), 2000);
    try {
      const res = await fetch(apiUrl('api/health', base ?? page), { signal: directCtl.signal, cache: 'no-store' });
      if (res.ok) {
        const body = await res.json();
        if (body && body.ok === true) return body as ServerHealth;
      }
    } catch {
      // Прямой сервер не ответил — продолжаем проверку через net
    } finally {
      clearTimeout(directTimer);
    }
  } else if (pageUrl.protocol === 'file:') {
    // file:// — прямого сервера быть не может, только сетевые маршруты через net
  }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await apiFetch('api/health', base, { signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.ok === true ? (body as ServerHealth) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export type LoginResult = { ok: true; session: Session } | { ok: false; reason: 'invalid' | 'too_many' | 'offline' | 'room_closed' | 'login_taken' | 'bad_login' | 'weak_password' | 'registration_closed' | 'no_free_rooms' | 'too_many_rooms' | 'forbidden' | 'bad_shift_pin' | 'lead_only' | 'shift_required' | 'bad_pin' };

/** Вход; room — в эту смену (без него диспетчерская начинает новую, а с resume — прошлую, если её стоит продолжить) */
export async function login(loginName: string, password: string, base?: string, room?: string, resume?: string): Promise<LoginResult> {
  try {
    const res = await apiFetch('api/login', base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: loginName, password, device: deviceInfo(), ...(room ? { room } : {}), ...(!room && resume ? { resume } : {}) })
    });
    if (res.status === 429) return { ok: false, reason: 'too_many' };
    // Код смены неверный или смена уже закрыта — отдельная причина: подключающийся должен понять, что дело в коде, а не в пароле
    if (res.status === 410) return { ok: false, reason: 'room_closed' };
    if (!res.ok) return { ok: false, reason: 'invalid' };
    return { ok: true, session: (await res.json()) as Session };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

/**
 * Сменить рабочее место, оставаясь тем же человеком и в той же смене.
 * Сервер отзывает прежнюю пару токенов и выдаёт новую с выбранной ролью.
 */
export async function switchSessionRole(session: Session, role: 'DISPATCHER' | 'SHIFT_LEAD', base?: string): Promise<LoginResult> {
  try {
    const res = await apiFetch('api/role', base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ role, ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}) })
    });
    if (res.status === 401) return { ok: false, reason: 'invalid' };
    if (res.status === 410) return { ok: false, reason: 'room_closed' };
    // Общая учётная запись диспетчера: в кабинет начальника — только входом под начальником
    if (res.status === 403) return { ok: false, reason: 'forbidden' };
    if (res.status === 429) return { ok: false, reason: 'too_many' };
    if (!res.ok) return { ok: false, reason: 'invalid' };
    return { ok: true, session: (await res.json()) as Session };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

/** Данные смены при входе на закрытом сервере: роль, создать (начальник) или код и PIN */
export interface ShiftChoice {
  role: 'DISPATCHER' | 'SHIFT_LEAD';
  /** Создать новую смену: только начальник; pin — свой PIN (4–8 цифр), пусто — выдаст сервер */
  create?: boolean;
  room?: string;
  pin?: string;
  /** Подсказка: код смены, которую это место вело последней */
  resume?: string;
}
export type EnterResult = { ok: true; session: Session; pin?: string } | Extract<LoginResult, { ok: false }>;

const ENTER_REASONS = new Set(['login_taken', 'bad_login', 'weak_password', 'registration_closed', 'no_free_rooms', 'too_many_rooms', 'bad_shift_pin', 'lead_only', 'shift_required', 'bad_pin', 'room_closed']);

/**
 * Вход или регистрация с выбранной ролью и данными смены — последний шаг мастера входа.
 * В ответе на создание смены — её PIN: начальник сообщает его диспетчерам вместе с кодом
 */
export async function enterShift(kind: 'login' | 'register', loginName: string, password: string, choice: ShiftChoice, base?: string): Promise<EnterResult> {
  try {
    const res = await apiFetch(kind === 'login' ? 'api/login' : 'api/register', base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        login: loginName, password, device: deviceInfo(), role: choice.role,
        ...(choice.create ? { create: true, ...(choice.pin ? { pin: choice.pin } : {}) } : {}),
        ...(!choice.create && choice.room ? { room: choice.room, pin: choice.pin ?? '' } : {}),
        ...(!choice.create && !choice.room && choice.resume ? { resume: choice.resume } : {})
      })
    });
    if (res.ok) {
      const body = (await res.json()) as Session & { pin?: string };
      const { pin, ...session } = body;
      return { ok: true, session, ...(pin ? { pin } : {}) };
    }
    const code = await res.json().then((b: { error?: string }) => b?.error).catch(() => undefined);
    if (code && ENTER_REASONS.has(code)) return { ok: false, reason: code as Extract<LoginResult, { ok: false }>['reason'] };
    if (res.status === 429) return { ok: false, reason: 'too_many' };
    return { ok: false, reason: 'invalid' };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

export type AccountCheck = { ok: true; login: string; role: string; shifts: { code: string; lead: boolean }[] } | { ok: false; reason: 'invalid' | 'too_many' | 'offline' };

/** Первый шаг входа: пароль верен — свои идущие смены (в них возвращаются без PIN) */
export async function checkAccount(loginName: string, password: string, base?: string): Promise<AccountCheck> {
  try {
    const res = await apiFetch('api/account/check', base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: loginName, password }) });
    if (res.status === 429) return { ok: false, reason: 'too_many' };
    if (!res.ok) return { ok: false, reason: 'invalid' };
    const b = await res.json();
    return { ok: true, login: String(b.login), role: String(b.role), shifts: Array.isArray(b.shifts) ? b.shifts : [] };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

/** Код и PIN своей смены: начальник сообщает их диспетчерам */
export async function fetchShiftAccess(session: Session, base?: string): Promise<{ room: string; pin: string | null; members: string[] } | null> {
  try {
    const res = await apiFetch('api/shift/access', base, { headers: { authorization: `Bearer ${session.token}` }, cache: 'no-store' });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

/** Регистрация своей учётной записи диспетчера; сразу вход в новую свою смену */
export async function register(loginName: string, password: string, base?: string): Promise<LoginResult> {
  try {
    const res = await apiFetch('api/register', base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: loginName, password, device: deviceInfo() })
    });
    if (res.ok) return { ok: true, session: (await res.json()) as Session };
    const code = await res.json().then((b: { error?: string }) => b?.error).catch(() => undefined);
    if (code === 'too_many_rooms') return { ok: false, reason: 'too_many_rooms' };
    if (res.status === 429) return { ok: false, reason: 'too_many' };
    if (code === 'login_taken' || code === 'bad_login' || code === 'weak_password' || code === 'registration_closed' || code === 'no_free_rooms') return { ok: false, reason: code };
    return { ok: false, reason: 'invalid' };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

export type RoomResult = { ok: true; session: Session } | { ok: false; reason: 'no_free_rooms' | 'forbidden' | 'offline' };

/** Открытый стенд: новая смена на сервере и вход в неё диспетчером; resume — код прошлой смены этого места */
export async function createRoom(base?: string, resume?: string): Promise<RoomResult> {
  try {
    const res = await apiFetch('api/rooms', base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device: deviceInfo(), ...(resume ? { resume } : {}) }) });
    if (res.status === 503) return { ok: false, reason: 'no_free_rooms' };
    if (!res.ok) return { ok: false, reason: 'forbidden' };
    return { ok: true, session: (await res.json()) as Session };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

// ── Память рабочего места: какую смену вело, продолжать ли прошлую ─────────────────────

const LAST_ROOM_KEY = 'lineops.lastRoom.v1';
const RESUME_KEY = 'lineops.resumePrevious';

/** Код смены, которую это место вело последней (переживает закрытие вкладки: по нему находится «прошлая смена») */
export function loadLastRoom(): string | null {
  try { return localStorage.getItem(LAST_ROOM_KEY) || null; } catch { return null; }
}
export function saveLastRoom(code: string | null): void {
  try { if (code) localStorage.setItem(LAST_ROOM_KEY, code); else localStorage.removeItem(LAST_ROOM_KEY); } catch { /* без хранилища */ }
}
/** При запуске продолжать прошлую смену, если её прервали: по умолчанию да */
export function loadResumePreference(): boolean {
  try { return localStorage.getItem(RESUME_KEY) !== '0'; } catch { return true; }
}
export function saveResumePreference(on: boolean): void {
  try { localStorage.setItem(RESUME_KEY, on ? '1' : '0'); } catch { /* без хранилища */ }
}

// ── Архив смен ─────────────────────────────────────────────────────────────────────────

export interface ShiftSummary {
  durationMin: number;
  simMin: number;
  airfield: { mode: 'SVO' | 'CUSTOM'; stands: number };
  tasks: { total: number; completed: number; cancelled: number; open: number; aog: number; urgent: number; routine: number };
  sla: { arrived: number; within: number; pct: number | null; avgArrivalMin: number | null; maxArrivalMin: number | null };
  algorithm: { decisions: number; avgSystemEtaMin: number | null; avgIntuitiveEtaMin: number | null; savedMin: number };
  topDefects: { name: string; count: number }[];
  /** ЧС смены (у смен до появления ЧС — нет) */
  emergencies?: {
    count: number; pausedCalls: number; pausedMin: number;
    list: { kind: string; label: string; zone: string; reason?: string; durationMin: number; people: number; sheltered: number; allShelteredMin: number | null; heldCalls: number; cleared: boolean }[];
  };
  /** Решение MCC за смену: решения, кто решал, отложенные по MEL */
  mcc?: {
    reviewed: number; rectified: number; deferred: number; aog: number; noFault: number; byLead: number; byTimeout: number;
    deferredList: { id: string; stand: string; tail?: string; fault: string; mel: string; melRef: string; dueAt: string; by: string }[];
  };
  crew: { b1: number; b2: number; a: number; total: number };
  people: { desks: string[]; engineers: number };
  closedReason: string;
}

export interface ArchivedShift {
  code: string;
  createdAt: number;
  closedAt: number;
  closeReason: string;
  summary: ShiftSummary | null;
}

export interface ArchivedTask {
  id: string;
  stand: string;
  defect: string;
  priority: 'AOG' | 'URGENT' | 'ROUTINE';
  status: 'QUEUED' | 'DISPATCHED' | 'WORKING' | 'COMPLETED' | 'CANCELLED';
  createdAtSimSec: number | null;
  arrivedAtSimSec: number | null;
  completedAtSimSec: number | null;
  cancelledAtSimSec: number | null;
  cancelReason: string | null;
  crew: string[];
  slaLimitMinutes: number;
}

export interface TimelineRow { kind: 'command' | 'decision' | 'event'; id: number; ts: number; time: string; summary: string; actor?: string; role?: string; type?: string; device?: string; deviceName?: string }

const authHeaders = (session: Session) => ({ authorization: `Bearer ${session.token}` });

/** Закрытые смены, новые первыми */
export async function fetchShifts(session: Session, limit = 30, base?: string): Promise<ArchivedShift[]> {
  try {
    const res = await apiFetch(`api/shifts?limit=${limit}`, base, { headers: authHeaders(session), cache: 'no-store' });
    return res.ok ? ((await res.json()) as ArchivedShift[]) : [];
  } catch { return []; }
}

export async function fetchShift(session: Session, code: string, base?: string): Promise<(ArchivedShift & { resumable: boolean; tasks: ArchivedTask[] }) | null> {
  try {
    const res = await apiFetch(`api/shifts?code=${encodeURIComponent(code)}`, base, { headers: authHeaders(session), cache: 'no-store' });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

export async function fetchShiftTimeline(session: Session, code: string, limit = 400, base?: string): Promise<TimelineRow[]> {
  try {
    const res = await apiFetch(`api/shifts/timeline?code=${encodeURIComponent(code)}&limit=${limit}`, base, { headers: authHeaders(session), cache: 'no-store' });
    return res.ok ? ((await res.json()).items as TimelineRow[]) : [];
  } catch { return []; }
}

/** Файл архивной смены: export — вся смена json, csv — лента событий */
export async function fetchShiftFile(session: Session, code: string, kind: 'export' | 'csv', base?: string): Promise<Blob | null> {
  try {
    const path = kind === 'export' ? `api/shifts/export?code=${encodeURIComponent(code)}` : `api/shifts/timeline?code=${encodeURIComponent(code)}&format=csv&limit=1000`;
    const res = await apiFetch(path, base, { headers: authHeaders(session), cache: 'no-store' });
    return res.ok ? await res.blob() : null;
  } catch { return null; }
}

/** Выгрузка журнала событий текущей смены с сервера в CSV (Критерий 22 / п. 3.2 ТЗ) */
export async function downloadShiftEventsCsv(session?: Session | null, base?: string): Promise<Blob | null> {
  if (!session) return null;
  try {
    const roomParam = session.room ? `?code=${encodeURIComponent(session.room)}` : '';
    const res = await apiFetch(`api/shift/events.csv${roomParam}`, base, {
      headers: authHeaders(session),
      cache: 'no-store'
    });
    return res.ok ? await res.blob() : null;
  } catch {
    return null;
  }
}

export type ResumeResult = { ok: true; session: Session } | { ok: false; reason: 'not_found' | 'no_free_rooms' | 'offline' };

/** Продолжить закрытую смену: новая смена начинается с её итогового состояния */
export async function resumeShift(session: Session, code: string, base?: string): Promise<ResumeResult> {
  try {
    const res = await apiFetch('api/shifts/resume', base, { method: 'POST', headers: { ...authHeaders(session), 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    if (res.status === 404) return { ok: false, reason: 'not_found' };
    if (res.status === 503) return { ok: false, reason: 'no_free_rooms' };
    if (!res.ok) return { ok: false, reason: 'offline' };
    return { ok: true, session: (await res.json()) as Session };
  } catch { return { ok: false, reason: 'offline' }; }
}

/** Срок рабочего токена (мс от эпохи); null — не прочитать */
export function tokenExpiresAt(token: string): number | null {
  try {
    const parts = token.split('.');
    // JWT — заголовок.нагрузка.подпись; прежний вид — нагрузка.подпись
    const body = parts.length === 3 ? parts[1] : parts[0];
    const json = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof json.exp === 'number' ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

export type RefreshResult = { ok: true; session: Session } | { ok: false; reason: 'expired' | 'room_closed' | 'offline' };

/** Продлить вход: новая пара токенов; смена, закрывшаяся сама, поднимается под тем же кодом */
export async function refreshSession(session: Session, base?: string): Promise<RefreshResult> {
  if (!session.refreshToken) return { ok: false, reason: 'expired' };
  try {
    const res = await apiFetch('api/refresh', base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refreshToken })
    });
    if (res.status === 410) return { ok: false, reason: 'room_closed' };
    if (!res.ok) return { ok: false, reason: res.status === 429 || res.status >= 500 ? 'offline' : 'expired' };
    return { ok: true, session: (await res.json()) as Session };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

export type AirportRoomResult =
  | { ok: true; session: Session; how: 'same' | 'live' | 'reopened' | 'created' }
  | { ok: false; reason: 'too_many_rooms' | 'no_free_rooms' | 'unsupported' | 'offline' | 'denied' };

/**
 * Смена аэропорта: у каждого аэропорта свой код смены. key — ключ аэропорта (engine/airports.ts),
 * hint — код, который это место помнит за ним. created — смена новая: схему надо прислать командой.
 */
export async function switchAirportRoom(session: Session, key: string, hint?: string, base?: string): Promise<AirportRoomResult> {
  try {
    const res = await apiFetch('api/rooms/airport', base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ key, ...(hint ? { hint } : {}) })
    });
    if (res.status === 501) return { ok: false, reason: 'unsupported' };
    if (res.status === 503) return { ok: false, reason: 'no_free_rooms' };
    if (res.status === 429) return { ok: false, reason: 'too_many_rooms' };
    if (!res.ok) return { ok: false, reason: 'denied' };
    const body = (await res.json()) as Session & { airport: { how: 'same' | 'live' | 'reopened' | 'created' } };
    const { airport, ...next } = body;
    return { ok: true, session: next, how: airport.how };
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

/** Какой код смены это место помнит за каждым аэропортом — у каждого пользователя свой список */
const airportRoomsKey = (login: string) => `lineops.airportRooms.v1:${login}`;
export function loadAirportRooms(login: string): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(airportRoomsKey(login)) || '{}') as Record<string, string>; } catch { return {}; }
}
export function saveAirportRoom(login: string, key: string, room: string): void {
  try {
    const map = loadAirportRooms(login);
    map[key] = room;
    localStorage.setItem(airportRoomsKey(login), JSON.stringify(map));
  } catch { /* без хранилища */ }
}

/** Выход: сервер отзывает оба токена и закрывает их сокеты. Без сети выход всё равно проходит на клиенте, токены истекут сами */
export async function logoutRemote(session: Session, base?: string): Promise<void> {
  try {
    await apiFetch('api/logout', base, {
      method: 'POST',
      headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
      keepalive: true
    });
  } catch {
    /* сервера нет: токен истечёт сам */
  }
}

/** Завершить свою смену: сервер подведёт итоги и отвяжет всех в боте */
export async function closeRoom(session: Session, base?: string): Promise<boolean> {
  try {
    const res = await apiFetch('api/rooms/close', base, { method: 'POST', headers: { authorization: `Bearer ${session.token}` } });
    return res.ok;
  } catch {
    return false;
  }
}

export async function fetchWorkers(base?: string, room?: string): Promise<WorkerOption[]> {
  try {
    const res = await apiFetch(`api/workers${room ? `?room=${encodeURIComponent(room)}` : ''}`, base, { cache: 'no-store' });
    return res.ok ? ((await res.json()) as WorkerOption[]) : [];
  } catch {
    return [];
  }
}

/** Полигон смены: для CUSTOM / VDNKH — элементы и связи, из которых строится карта навигатора */
export interface RoomScene {
  mode: AirfieldMode;
  rev: number;
  elements: AirportElement[];
  connections: AirportConnection[];
}

export async function fetchScene(session: Session, base?: string): Promise<RoomScene | null> {
  try {
    const res = await apiFetch('api/scene', base, { headers: { authorization: `Bearer ${session.token}` }, cache: 'no-store' });
    return res.ok ? ((await res.json()) as RoomScene) : null;
  } catch {
    return null;
  }
}

export interface JournalEvent {
  id: number;
  ts: number;
  actor: string;
  type: string;
  data: Record<string, unknown>;
}

/** Единая лента смены: команды, решения и служебные события */
export async function fetchTimeline(
  session: Session,
  opts: { limit?: number; kinds?: ('command' | 'decision' | 'event')[] } = {},
  base?: string
): Promise<TimelineRow[]> {
  const limit = opts.limit ?? 200;
  const kinds = (opts.kinds ?? ['command', 'decision', 'event']).join(',');
  try {
    const res = await apiFetch(`api/timeline?limit=${limit}&kinds=${encodeURIComponent(kinds)}`, base, {
      headers: { authorization: `Bearer ${session.token}` },
      cache: 'no-store'
    });
    return res.ok ? (((await res.json()) as { items?: TimelineRow[] }).items ?? []) : [];
  } catch {
    return [];
  }
}

export async function fetchJournal(session: Session, limit = 100, base?: string): Promise<JournalEvent[]> {
  try {
    const res = await apiFetch(`api/journal?limit=${limit}`, base, {
      headers: { authorization: `Bearer ${session.token}` },
      cache: 'no-store'
    });
    return res.ok ? ((await res.json()) as JournalEvent[]) : [];
  } catch {
    return [];
  }
}

/**
 * Сессия переживает закрытие вкладки и перезапуск браузера (вход продлевается сам токеном продления).
 * У приложения инженера свой ключ: открытый рядом телефон не затирает вход диспетчерской.
 */
const sessionKey = (scope: 'desk' | 'engineer') => (scope === 'desk' ? SESSION_KEY : `${SESSION_KEY}.engineer`);
export function loadSession(scope: 'desk' | 'engineer' = 'desk'): Session | null {
  try {
    // Раньше сессия жила только во вкладке (sessionStorage): переносим, чтобы выкатка никого не выкинула
    const raw = localStorage.getItem(sessionKey(scope)) ?? sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    return s && typeof s.token === 'string' && typeof s.role === 'string' ? s : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session | null, scope: 'desk' | 'engineer' = 'desk'): void {
  try {
    if (session) localStorage.setItem(sessionKey(scope), JSON.stringify(session));
    else localStorage.removeItem(sessionKey(scope));
    sessionStorage.removeItem(SESSION_KEY);
  } catch { /* режим без хранилища */ }
}

/** room_closed — смена закрыта на сервере: переподключаться некуда
 * preempted — выполнен вход с другого устройства: повторные подключения блокируются */
export type LinkStatus = 'connecting' | 'open' | 'closed' | 'denied' | 'room_closed' | 'preempted';

export interface LinkHandlers {
  onMessage: (msg: Record<string, unknown>) => void;
  onStatus?: (status: LinkStatus) => void;
}

/** Закрытие с этими кодами означает «токен не принят»: переподключаться бессмысленно */
const DENIED_CODES = new Set([4003, 4004]);

/**
 * Сервер шлёт {t:'hb'} раз в 15 с. Тишина дольше двух кругов — связь мертва,
 * хотя браузер ещё считает сокет открытым (сеть пропала без закрытия TCP):
 * соединение бросается и открывается заново. Проверка включается после
 * первого hb — со старым сервером без hb ничего не меняется.
 */
const HEARTBEAT_STALE_MS = 35_000;

/**
 * WebSocket с переподключением. Пока связи нет, сообщения не копятся:
 * диспетчерская каждую секунду шлёт свежий снимок, старый смысла не имеет.
 */
export class ServerLink {
  private socket: SocketLike | null = null;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private lastSeen = 0;
  private serverBeats = false;
  private watchdog: ReturnType<typeof setInterval>;
  private staleMs: number;
  private pending: Record<string, unknown>[] = [];
  status: LinkStatus = 'connecting';

  constructor(private session: Session, private handlers: LinkHandlers, private base?: string, opts: { staleMs?: number } = {}) {
    this.staleMs = opts.staleMs ?? HEARTBEAT_STALE_MS;
    this.watchdog = setInterval(this.checkAlive, Math.min(5000, this.staleMs / 3));
    this.open();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline);
      window.addEventListener('offline', this.onOffline);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility);
    }
  }

  private checkAlive = () => {
    if (!this.serverBeats || this.status !== 'open' || !this.socket) return;
    if (Date.now() - this.lastSeen <= this.staleMs) return;
    // Сокет «открыт», но сервер молчит: закрытия можно ждать минутами — не ждём
    const dead = this.socket;
    dead.onclose = dead.onmessage = dead.onerror = null;
    try { dead.close(); } catch { /* уже закрыт */ }
    this.socket = null;
    this.setStatus('closed');
    this.schedule();
  };

  /** Телефон снова в сети (сменил вышку, переключился LTE/Wi-Fi, вышел из лифта) */
  private onOnline = () => {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.socket) {
      // Прежний сокет после смены интерфейса почти наверняка half-open: закрываем без задержек
      const dead = this.socket;
      dead.onclose = dead.onmessage = dead.onerror = null;
      try { dead.close(); } catch { /* уже закрыт */ }
      this.socket = null;
    }
    this.setStatus('closed');
    this.attempt = 0;
    // Джиттер 0..800 мс для защиты от thundering herd при массовом возврате в сеть на перроне
    const jitter = Math.floor(Math.random() * 800);
    this.timer = setTimeout(() => this.open(), jitter);
  };

  /** Потеря сети: своевременно закрываем сокет, не ожидая TCP-таймаута */
  private onOffline = () => {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    if (this.socket) {
      const dead = this.socket;
      dead.onclose = dead.onmessage = dead.onerror = null;
      try { dead.close(); } catch { /* уже закрыт */ }
      this.socket = null;
    }
    this.setStatus('closed');
  };

  /** Экран включился / вкладка стала активной после неактивности */
  private onVisibility = () => {
    if (this.stopped || typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      if (this.status !== 'open' || (this.serverBeats && Date.now() - this.lastSeen > this.staleMs / 2)) {
        this.reconnectNow();
      } else {
        this.touch();
      }
    }
  };

  private setStatus(s: LinkStatus) {
    this.status = s;
    this.handlers.onStatus?.(s);
  }

  private open() {
    if (this.stopped) return;
    this.setStatus('connecting');
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      if (this.status === 'connecting' && this.socket) {
        const dead = this.socket;
        dead.onclose = dead.onmessage = dead.onerror = null;
        try { dead.close(); } catch { /* уже закрыт */ }
        this.socket = null;
        this.setStatus('closed');
        if (!this.base) net.reportSocketFailure();
        this.schedule();
      }
    }, 10_000);

    let ws: SocketLike;
    try {
      // С явным адресом — напрямую; иначе по маршруту из настроек (прямой или через узел LineProxy)
      ws = this.base ? (new WebSocket(wsUrl(this.base)) as unknown as SocketLike) : net.openSocket(wsUrl);
    } catch {
      if (this.connectTimer) clearTimeout(this.connectTimer);
      this.schedule();
      return;
    }
    this.socket = ws;
    this.lastSeen = Date.now();
    ws.onopen = () => {
      this.attempt = 0;
      ws.send(JSON.stringify({ t: 'auth', token: this.session.token }));
    };
    ws.onmessage = ev => {
      let msg: unknown;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      const m = msg as Record<string, unknown>;
      this.lastSeen = Date.now();
      if (m.t === 'hb') { this.serverBeats = true; return; }
      if (m.t === 'ready') {
        if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
        this.setStatus('open');
        this.attempt = 0;
        this.flushPending();
      }
      if (m.t === 'session_preempted') { this.setStatus('preempted'); return; }
      this.handlers.onMessage(m);
    };
    ws.onclose = ev => {
      if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
      this.socket = null;
      if (this.stopped) return;
      if (DENIED_CODES.has(ev.code)) { this.pending = []; this.setStatus('denied'); return; }
      if (ev.code === 4410) { this.pending = []; this.setStatus('room_closed'); return; }
      if (ev.code === 4009 || this.status === 'preempted') { this.setStatus('preempted'); return; }
      this.setStatus('closed');
      // Сокет оборвался сам (не отказ в доступе и не закрытие смены): возможно, маршрут умер — выбрать другой
      if (!this.base && ev.code === 1006) net.reportSocketFailure();
      this.schedule();
    };
    ws.onerror = () => { /* за ошибкой всегда следует close */ };
  }

  private flushPending() {
    if (this.status !== 'open' || !this.socket || this.socket.readyState !== 1) return;
    while (this.pending.length > 0) {
      const msg = this.pending.shift();
      if (msg) this.socket.send(JSON.stringify(msg));
    }
  }

  private schedule() {
    if (this.stopped) return;
    const maxBackoff = 10_000;
    const baseBackoff = 1000;
    const ceiling = Math.min(maxBackoff, baseBackoff * (2 ** Math.min(this.attempt++, 10)));
    // Full Jitter (AWS pattern): случайная задержка от 0 до ceiling для предотвращения thundering herd
    const delay = Math.floor(Math.random() * ceiling);
    this.timer = setTimeout(() => this.open(), delay);
  }

  reconnectNow() {
    if (this.stopped) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
    if (this.socket) {
      const dead = this.socket;
      dead.onclose = dead.onmessage = dead.onerror = null;
      try { dead.close(); } catch { /* уже закрыт */ }
      this.socket = null;
    }
    this.open();
  }

  touch() {
    if (this.status === 'open' && this.socket && this.socket.readyState === 1) {
      try { this.socket.send(JSON.stringify({ t: 'seen', ts: Date.now() })); } catch { /* сокет в процессе */ }
    }
  }

  /** @returns true, если сообщение ушло или поставлено в очередь отправки */
  send(msg: Record<string, unknown>): boolean {
    if (this.status === 'open' && this.socket && this.socket.readyState === 1) {
      this.socket.send(JSON.stringify(msg));
      return true;
    }
    if (this.status === 'connecting' || this.status === 'closed') {
      if (this.pending.length < 50) this.pending.push(msg);
      return true;
    }
    return false;
  }

  close() {
    this.stopped = true;
    this.pending = [];
    clearInterval(this.watchdog);
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('offline', this.onOffline);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
    if (this.timer) clearTimeout(this.timer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.socket?.close();
    this.socket = null;
  }
}

export type MetarResult = { ok: true; mode: string; reason: string; raw: string } | { ok: false; reason: string };

/** Погода смены по свежей сводке METAR аэродрома (через сервер) */
export async function requestMetarWeather(session: Session, base?: string): Promise<MetarResult> {
  try {
    const res = await apiFetch('api/weather/metar', base, { method: 'POST', headers: { authorization: `Bearer ${session.token}` } });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, mode: body.mode, reason: body.reason, raw: body.raw };
    return { ok: false, reason: res.status === 502 ? 'Сводка METAR сейчас недоступна' : res.status === 401 ? 'Нужен вход диспетчера' : `Ошибка сервера (${res.status})` };
  } catch {
    return { ok: false, reason: 'Сервер не отвечает' };
  }
}
