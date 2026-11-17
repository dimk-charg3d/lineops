/**
 * ============================================================================
 * LINEPROXY v1: ШИФРОВАННЫЙ ТУННЕЛЬ ДО ПРОМЕЖУТОЧНОГО УЗЛА
 * ----------------------------------------------------------------------------
 * Зачем. Телефон инженера и сайт должны добираться до сервера смены даже там,
 * где прямой адрес закрыт, меняется или недоступен: за NAT, в чужой сети, при
 * сменившемся IP. Для этого между приложением и сервером стоит промежуточный
 * узел (relay) на VPS, а канал до него защищён собственным слоем шифрования,
 * который работает и без доверия к сети, и без HTTPS: в Android WebView страница
 * с http:// не получает WebCrypto, поэтому криптография — чистый JS (@noble),
 * одинаково в браузере и в Node.
 *
 * Что внутри. Это не изобретение примитивов, а схема в духе Noise_NNpsk:
 *   X25519 (эфемерные ключи на сессию) + общий секрет K из ссылки-приглашения;
 *   HKDF-SHA256 для ключей; ChaCha20-Poly1305 для записей; HMAC-SHA256 для
 *   проверки сторон. Эфемерные ключи дают прямую секретность: украденный K
 *   не раскрывает уже записанный трафик. Без K узел молчит: неверное
 *   приглашение неотличимо от закрытого порта, ответа-подсказки нет.
 *
 * Рукопожатие (по WebSocket, бинарные кадры):
 *   C→S  HELLO : 0x01 ver kid(8) epk_c(32) nonce_c(16) pad  HMAC(Kauth, всё до тега)
 *   S→C  HELLO : 0x02 epk_s(32) nonce_s(16) pad  HMAC(Kauth, "s1" ‖ HELLO_C ‖ всё до тега)
 *   ключи      : HKDF(dh ‖ K, salt = H(nonce_c ‖ nonce_s), info = "lineproxy v1" ‖ H(транскрипт))
 *   C→S  первая запись FIN доказывает, что у клиента те же ключи.
 *
 * Записи: [тип 1][seq 8][шифртекст]. Nonce = префикс направления (4) ‖ seq (8),
 * AAD = тип ‖ seq. Счётчик строго возрастает: повтор, перестановка и подмена
 * кадра отвергаются. Перед шифрованием к данным добавляется случайное
 * заполнение (0–31 байт), чтобы длина кадра не выдавала размер сообщения.
 *
 * Это схема проекта, не прошедшая независимого аудита; поверх неё желательно и
 * TLS (wss://), если у узла есть домен и сертификат.
 * ============================================================================
 */
import { x25519 } from '@noble/curves/ed25519.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { randomBytes } from '@noble/hashes/utils.js';

export const LP_VERSION = 1;
export const KEY_BYTES = 32;
/** Самое большое сообщение мультиплекса: запросы и ответы API с запасом */
export const MAX_MESSAGE = 1024 * 1024;

const T_HELLO_C = 0x01;
const T_HELLO_S = 0x02;
/** Типы записей после рукопожатия */
export const REC = { FIN: 0x01, DATA: 0x10, PING: 0x11, PONG: 0x12, BYE: 0x13 } as const;

const te = new TextEncoder();
const td = new TextDecoder();

export class LpError extends Error {
  code: 'bad_hello' | 'bad_key' | 'bad_tag' | 'bad_record' | 'replay' | 'too_big' | 'bad_message';
  constructor(code: 'bad_hello' | 'bad_key' | 'bad_tag' | 'bad_record' | 'replay' | 'too_big' | 'bad_message', message?: string) {
    super(message ?? code);
    this.code = code;
    this.name = 'LpError';
  }
}

export const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** Сравнение без утечки по времени */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

// ─── Ключ-приглашение ─────────────────────────────────────────────────────────

export const newPsk = (): Uint8Array => randomBytes(KEY_BYTES);

const b64u = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64u = (s: string): Uint8Array => {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
};
export const pskToText = b64u;
export function pskFromText(text: string): Uint8Array {
  let k: Uint8Array;
  try { k = fromB64u(text.trim()); } catch { throw new LpError('bad_key', 'Ключ не похож на ключ LineProxy'); }
  if (k.length !== KEY_BYTES) throw new LpError('bad_key', 'Ключ должен быть 32 байта');
  return k;
}

const authKeyOf = (psk: Uint8Array) => hkdf(sha256, psk, undefined, te.encode('lineproxy v1 auth'), 32);
/** Короткий опознавательный знак ключа: узел с несколькими ключами понимает, каким из них проверять */
export const keyIdOf = (psk: Uint8Array): Uint8Array => sha256(concat(te.encode('lineproxy v1 kid'), psk)).slice(0, 8);

// ─── Рукопожатие ──────────────────────────────────────────────────────────────

const pad = () => randomBytes(1 + (randomBytes(1)[0] % 24));

export interface ClientHandshake {
  /** Кадр HELLO для узла */
  hello: Uint8Array;
  /** Завершить рукопожатие по ответу узла; бросает LpError, если узел не знает ключ */
  finish(reply: Uint8Array): Session;
}

export function startClient(psk: Uint8Array): ClientHandshake {
  const esk = x25519.utils.randomSecretKey();
  const epk = x25519.getPublicKey(esk);
  const nonce = randomBytes(16);
  const p = pad();
  const body = concat(Uint8Array.of(T_HELLO_C, LP_VERSION), keyIdOf(psk), epk, nonce, Uint8Array.of(p.length), p);
  const hello = concat(body, hmac(sha256, authKeyOf(psk), body));
  return {
    hello,
    finish(reply: Uint8Array): Session {
      const { epkS, nonceS, bodyS, tag } = parseServerHello(reply);
      const expect = hmac(sha256, authKeyOf(psk), concat(te.encode('s1'), hello, bodyS));
      if (!equalBytes(tag, expect)) throw new LpError('bad_tag', 'Узел не подтвердил знание ключа');
      return deriveSession('client', psk, x25519.getSharedSecret(esk, epkS), nonce, nonceS, hello, bodyS);
    }
  };
}

function parseServerHello(buf: Uint8Array) {
  if (buf.length < 1 + 32 + 16 + 1 + 32 || buf[0] !== T_HELLO_S) throw new LpError('bad_hello');
  const padLen = buf[49];
  const bodyLen = 50 + padLen;
  if (buf.length !== bodyLen + 32) throw new LpError('bad_hello');
  return { epkS: buf.slice(1, 33), nonceS: buf.slice(33, 49), bodyS: buf.slice(0, bodyLen), tag: buf.slice(bodyLen) };
}

export interface ServerAccept {
  /** Ответный кадр HELLO */
  reply: Uint8Array;
  session: Session;
}

/**
 * Узел принимает HELLO. lookup по опознавательному знаку отдаёт ключ или null.
 * null — молчание: узел ничего не отвечает тому, кто не знает ключ.
 */
export function acceptHello(hello: Uint8Array, lookup: (kid: Uint8Array) => Uint8Array | null): ServerAccept | null {
  if (hello.length < 2 + 8 + 32 + 16 + 1 + 32 || hello[0] !== T_HELLO_C || hello[1] !== LP_VERSION) return null;
  const padLen = hello[58];
  const bodyLen = 59 + padLen;
  if (hello.length !== bodyLen + 32) return null;
  const psk = lookup(hello.slice(2, 10));
  if (!psk) return null;
  const body = hello.slice(0, bodyLen);
  if (!equalBytes(hello.slice(bodyLen), hmac(sha256, authKeyOf(psk), body))) return null;
  const epkC = hello.slice(10, 42);
  const nonceC = hello.slice(42, 58);

  const esk = x25519.utils.randomSecretKey();
  const nonceS = randomBytes(16);
  const p = pad();
  const bodyS = concat(Uint8Array.of(T_HELLO_S), x25519.getPublicKey(esk), nonceS, Uint8Array.of(p.length), p);
  const tag = hmac(sha256, authKeyOf(psk), concat(te.encode('s1'), hello, bodyS));
  let dh: Uint8Array;
  try { dh = x25519.getSharedSecret(esk, epkC); } catch { return null; }
  return { reply: concat(bodyS, tag), session: deriveSession('server', psk, dh, nonceC, nonceS, hello, bodyS) };
}

function deriveSession(role: 'client' | 'server', psk: Uint8Array, dh: Uint8Array, nonceC: Uint8Array, nonceS: Uint8Array, helloC: Uint8Array, bodyS: Uint8Array): Session {
  const salt = sha256(concat(nonceC, nonceS));
  const info = concat(te.encode('lineproxy v1 keys'), sha256(concat(helloC, bodyS)));
  const okm = hkdf(sha256, concat(dh, psk), salt, info, 72);
  const c2s = { key: okm.slice(0, 32), prefix: okm.slice(32, 36) };
  const s2c = { key: okm.slice(36, 68), prefix: okm.slice(68, 72) };
  return role === 'client' ? new Session(c2s, s2c) : new Session(s2c, c2s);
}

// ─── Записи ───────────────────────────────────────────────────────────────────

interface Dir { key: Uint8Array; prefix: Uint8Array }

export class Session {
  private sendSeq = 0;
  private recvSeq = 0;
  private tx: Dir;
  private rx: Dir;
  constructor(tx: Dir, rx: Dir) {
    this.tx = tx;
    this.rx = rx;
  }

  private static header(type: number, seq: number): Uint8Array {
    const h = new Uint8Array(9);
    h[0] = type;
    const dv = new DataView(h.buffer);
    dv.setUint32(1, Math.floor(seq / 2 ** 32));
    dv.setUint32(5, seq >>> 0);
    return h;
  }
  private static nonce(prefix: Uint8Array, header: Uint8Array): Uint8Array {
    return concat(prefix, header.slice(1));
  }

  /** Зашифровать запись; к данным добавляется случайное заполнение */
  seal(type: number, payload: Uint8Array): Uint8Array {
    if (payload.length > MAX_MESSAGE + 4096) throw new LpError('too_big');
    const padLen = randomBytes(1)[0] % 32;
    const plain = concat(payload, randomBytes(padLen), Uint8Array.of(padLen));
    const header = Session.header(type, this.sendSeq++);
    const ct = chacha20poly1305(this.tx.key, Session.nonce(this.tx.prefix, header), header).encrypt(plain);
    return concat(header, ct);
  }

  /** Расшифровать запись: подмена, повтор и перестановка отвергаются */
  open(frame: Uint8Array): { type: number; payload: Uint8Array } {
    if (frame.length < 9 + 16 + 1) throw new LpError('bad_record');
    const header = frame.slice(0, 9);
    const dv = new DataView(header.buffer);
    const seq = dv.getUint32(1) * 2 ** 32 + dv.getUint32(5);
    if (seq !== this.recvSeq) throw new LpError('replay', 'Нарушен порядок записей');
    let plain: Uint8Array;
    try {
      plain = chacha20poly1305(this.rx.key, Session.nonce(this.rx.prefix, header), header).decrypt(frame.slice(9));
    } catch {
      throw new LpError('bad_record', 'Запись не прошла проверку');
    }
    this.recvSeq++;
    const padLen = plain[plain.length - 1];
    if (plain.length < 1 + padLen) throw new LpError('bad_record');
    return { type: header[0], payload: plain.slice(0, plain.length - 1 - padLen) };
  }
}

// ─── Мультиплекс: запросы и сокеты внутри одного туннеля ──────────────────────

/** Виды сообщений внутри записи DATA */
export const MSG = { REQ: 1, RES: 2, WS_OPEN: 3, WS_OPENED: 4, WS_TEXT: 5, WS_BIN: 6, WS_CLOSE: 7, ERR: 8 } as const;
export type MsgKind = (typeof MSG)[keyof typeof MSG];

export interface Msg {
  kind: MsgKind;
  /** Номер потока: один HTTP-запрос или один WebSocket */
  sid: number;
  meta: Record<string, unknown> | null;
  body: Uint8Array;
}

/** [вид 1][поток 4][длина meta 4][meta JSON][тело] */
export function encodeMsg(m: { kind: MsgKind; sid: number; meta?: Record<string, unknown> | null; body?: Uint8Array }): Uint8Array {
  const meta = m.meta ? te.encode(JSON.stringify(m.meta)) : new Uint8Array(0);
  const body = m.body ?? new Uint8Array(0);
  if (meta.length + body.length > MAX_MESSAGE) throw new LpError('too_big');
  const head = new Uint8Array(9);
  head[0] = m.kind;
  const dv = new DataView(head.buffer);
  dv.setUint32(1, m.sid);
  dv.setUint32(5, meta.length);
  return concat(head, meta, body);
}

export function decodeMsg(buf: Uint8Array): Msg {
  if (buf.length < 9) throw new LpError('bad_message');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const metaLen = dv.getUint32(5);
  if (9 + metaLen > buf.length) throw new LpError('bad_message');
  let meta: Record<string, unknown> | null = null;
  if (metaLen > 0) {
    try { meta = JSON.parse(td.decode(buf.slice(9, 9 + metaLen))); } catch { throw new LpError('bad_message'); }
  }
  return { kind: buf[0] as MsgKind, sid: dv.getUint32(1), meta, body: buf.slice(9 + metaLen) };
}

// ─── Ссылка-приглашение ───────────────────────────────────────────────────────

export interface RelayLink {
  /** Адрес узла: host:port */
  host: string;
  port: number;
  /** wss:// — у узла есть TLS (домен и сертификат); иначе ws://, защита целиком на LineProxy */
  tls: boolean;
  key: Uint8Array;
  name: string;
  /** Путь туннеля на узле; по умолчанию /lp. Другой — когда узел стоит за nginx домена: wss://charg3d.ru/lineops/lp */
  path?: string;
}

/** lineproxy://host:port?k=<ключ>&n=<имя>&tls=1 */
export function formatLink(l: RelayLink): string {
  const q = new URLSearchParams({ k: pskToText(l.key) });
  if (l.name) q.set('n', l.name);
  if (l.tls) q.set('tls', '1');
  return `lineproxy://${l.host}:${l.port}${l.path && l.path !== '/lp' ? l.path : ''}?${q.toString()}`;
}

export function parseLink(text: string): RelayLink {
  let u: URL;
  try { u = new URL(text.trim()); } catch { throw new LpError('bad_key', 'Это не ссылка LineProxy'); }
  if (u.protocol !== 'lineproxy:') throw new LpError('bad_key', 'Ссылка должна начинаться с lineproxy://');
  const port = Number(u.port || 0);
  if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) throw new LpError('bad_key', 'В ссылке нет адреса узла или порта');
  const k = u.searchParams.get('k');
  if (!k) throw new LpError('bad_key', 'В ссылке нет ключа');
  const path = u.pathname && u.pathname !== '/' ? u.pathname : '/lp';
  if (!/^\/[A-Za-z0-9_\-./]{1,100}$/.test(path) || path.includes('..')) throw new LpError('bad_key', 'Неверный путь узла в ссылке');
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port, tls: u.searchParams.get('tls') === '1', key: pskFromText(k), name: (u.searchParams.get('n') ?? '').slice(0, 40), ...(path !== '/lp' ? { path } : {}) };
}
