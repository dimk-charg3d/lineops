/**
 * Шифрование данных в базе (AES-256-GCM, встроенный node:crypto).
 *
 * Ключ задаётся переменной LINEOPS_DATA_KEY: 64 шестнадцатеричных знака (32 байта) или
 * парольная фраза от 16 знаков (из неё ключ выводится scrypt). Без ключа данные
 * хранятся как раньше. Шифруется то, что раскрывает людей и позволяет подделать вход:
 * снимки смен, содержимое команд, решений и событий, имена в привязках Telegram и
 * значения таблицы meta (секрет подписи токенов, PIN инженеров). Время, смена,
 * приоритет, ETA и прочие поля для запросов остаются открытыми.
 *
 * Запись: «enc1:» + base64url(случайный IV 12 байт | тег 16 байт | шифртекст).
 * Метка поля (например, «snapshots.data») входит в проверяемые данные, поэтому
 * зашифрованное значение нельзя подсунуть в другое поле. Значения без префикса
 * читаются как есть: так работают базы, созданные до включения шифрования.
 * Ключ потерян или неверен: чтение зашифрованного значения бросает ошибку, сервер
 * не запускается молча с пустыми данными.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

const PREFIX = 'enc1:';
const KEY_SALT = 'lineops-data-key-v1';

/** Ключ из строки настройки; null — шифрование выключено */
export function deriveKey(secret) {
  if (secret == null || String(secret).trim() === '') return null;
  const s = String(secret).trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, 'hex');
  if (s.length < 16) throw new Error('LINEOPS_DATA_KEY: нужны 64 шестнадцатеричных знака или фраза от 16 знаков');
  return scryptSync(s, KEY_SALT, 32);
}

export const isSealed = v => typeof v === 'string' && v.startsWith(PREFIX);

export function createSealer(secret) {
  const key = deriveKey(secret);

  const seal = (plain, label) => {
    if (!key) return plain;
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(label));
    const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
    return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
  };

  const open = (text, label) => {
    if (!isSealed(text)) return text;
    if (!key) throw new Error(`${label}: данные зашифрованы, а LINEOPS_DATA_KEY не задан`);
    const raw = Buffer.from(text.slice(PREFIX.length), 'base64url');
    if (raw.length < 29) throw new Error(`${label}: запись повреждена`);
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(label));
    d.setAuthTag(raw.subarray(12, 28));
    try {
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch {
      throw new Error(`${label}: не удалось расшифровать (неверный ключ или запись подменена)`);
    }
  };

  return {
    enabled: !!key,
    seal,
    open,
    /** Объект → текст для записи: JSON, а при включённом ключе зашифрованная строка */
    sealJson: (obj, label) => seal(JSON.stringify(obj), label),
    /** Значение из базы → объект. Принимает текст (SQLite), готовый объект или строку jsonb (PostgreSQL) */
    openJson: (raw, label) => {
      if (typeof raw !== 'string') return raw;
      return JSON.parse(isSealed(raw) ? open(raw, label) : raw);
    },
    /** В столбец jsonb PostgreSQL строка идёт как JSON-строка в кавычках */
    pgJson: text => (isSealed(text) ? JSON.stringify(text) : text)
  };
}
