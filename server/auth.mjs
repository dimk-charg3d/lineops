/**
 * Пароли и токены сессий.
 * Пароль хранится как scrypt-хэш с солью. Токен — подписанная HMAC-SHA256
 * строка с ролью и сроком действия: сервер не хранит сессий, поэтому
 * перезапуск не выкидывает людей из системы.
 */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export function hashPassword(password, salt = randomBytes(16)) {
  const hash = scryptSync(password, salt, 32);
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

/** Сравнение строк за постоянное время (длина тоже не выдаётся) */
export function safeEqual(a, b) {
  const ha = createHmac('sha256', 'cmp').update(String(a)).digest();
  const hb = createHmac('sha256', 'cmp').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

const b64 = buf => Buffer.from(buf).toString('base64url');

export function signToken(payload, secret, ttlSec, nowMs = Date.now()) {
  const body = b64(JSON.stringify({ ...payload, exp: Math.floor(nowMs / 1000) + ttlSec }));
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

/** @returns {object|null} полезная нагрузка или null: подпись неверна, токен просрочен или испорчен */
export function verifyToken(token, secret, nowMs = Date.now()) {
  if (typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  if (!safeEqual(sig, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= nowMs) return null;
    return payload;
  } catch {
    return null;
  }
}
