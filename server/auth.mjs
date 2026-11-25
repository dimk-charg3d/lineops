/**
 * Пароли и токены сессий.
 * Пароль хранится как scrypt-хэш с солью. Токен — JWT с подписью HS256: роль,
 * смена и срок действия; сервер не хранит сессий, поэтому перезапуск не выкидывает
 * людей из системы. Пара токенов: короткий для работы и долгий (typ: refresh) для продления.
 */
import { createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';

const scryptAsync = (password, salt, keylen) =>
  new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });

export function hashPassword(password, salt = randomBytes(16)) {
  const hash = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function hashPasswordAsync(password, salt = randomBytes(16)) {
  const hash = await scryptAsync(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = scryptSync(String(password), salt, expected.length);
  return timingSafeEqual(actual, expected);
}

export async function verifyPasswordAsync(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = await scryptAsync(String(password), salt, expected.length);
  return timingSafeEqual(actual, expected);
}

/** Сравнение строк за постоянное время (длина тоже не выдаётся) */
export function safeEqual(a, b) {
  const ha = createHmac('sha256', 'cmp').update(String(a)).digest();
  const hb = createHmac('sha256', 'cmp').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

const b64 = buf => Buffer.from(buf).toString('base64url');
const JWT_HEADER = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

/**
 * JWT (RFC 7519) с подписью HS256: заголовок.полезная нагрузка.подпись.
 * В нагрузку добавляются iat и exp (секунды); остальное — от вызывающего (роль, смена, jti, typ).
 */
export function signToken(payload, secret, ttlSec, nowMs = Date.now()) {
  const iat = Math.floor(nowMs / 1000);
  const body = b64(JSON.stringify({ ...payload, iat, exp: iat + ttlSec }));
  const sig = createHmac('sha256', secret).update(`${JWT_HEADER}.${body}`).digest('base64url');
  return `${JWT_HEADER}.${body}.${sig}`;
}

/**
 * @returns {object|null} полезная нагрузка или null: подпись неверна, алгоритм не HS256, токен просрочен или испорчен.
 * Токены прежнего вида (нагрузка.подпись, без заголовка) принимаются до своего срока — выкатка никого не выкидывает.
 */
export function verifyToken(token, secret, nowMs = Date.now()) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.split('.');
  let signed, body, sig;
  if (parts.length === 3) {
    try {
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      if (header?.alg !== 'HS256') return null;
    } catch {
      return null;
    }
    [, body, sig] = parts;
    signed = `${parts[0]}.${body}`;
  } else if (parts.length === 2) {
    [body, sig] = parts;
    signed = body;
  } else {
    return null;
  }
  if (!body) return null;
  const expected = createHmac('sha256', secret).update(signed).digest('base64url');
  if (!safeEqual(sig, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= nowMs) return null;
    return payload;
  } catch {
    return null;
  }
}
