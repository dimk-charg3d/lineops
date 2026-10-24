/**
 * Журнал работы сервера: одна строка JSON на событие в stdout.
 *
 * Два журнала LineOps и чем они отличаются:
 *   — журнал смены (store: commands / decisions / events) — что произошло в
 *     смене и кто это сделал; хранится в базе, отдаётся через API;
 *   — этот журнал работы — как работал сервер: запросы, подключения, отказы,
 *     ошибки, время ответа. Его собирает Docker (docker compose logs api).
 *
 * Строка: {"ts":"…","level":"info","msg":"http","reqId":"…",…}. Поля с паролями,
 * токенами и PIN заменяются на «[скрыто]» до записи.
 *
 *   LINEOPS_LOG_LEVEL   debug | info | warn | error (info)
 *   LINEOPS_LOG_FORMAT  json | pretty (pretty в терминале, json в контейнере)
 */

export const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, fatal: 50 };

const SECRET_KEY = /pass(word)?|token|secret|pin|authorization|cookie/i;
const MAX_DEPTH = 4;

/** Копия полей для журнала: секреты скрыты, ошибки развёрнуты, глубина ограничена */
export function redact(value, depth = 0) {
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[…]';
  if (Array.isArray(value)) return value.slice(0, 50).map(v => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) && v != null && v !== '' ? '[скрыто]' : redact(v, depth + 1);
  return out;
}

const PRETTY_COLOR = { debug: 90, info: 36, warn: 33, error: 31, fatal: 35 };

function pretty(rec) {
  const { ts, level, msg, ...rest } = rec;
  const tail = Object.keys(rest).length ? ' ' + JSON.stringify(rest) : '';
  return `\x1b[${PRETTY_COLOR[level]}m${ts.slice(11, 23)} ${level.padEnd(5)}\x1b[0m ${msg}${tail}`;
}

/**
 * @param {{ level?: string, format?: 'json'|'pretty', write?: (line: string) => void, now?: () => number, base?: object }} [opts]
 */
export function createLogger({
  level = process.env.LINEOPS_LOG_LEVEL || 'info',
  format = process.env.LINEOPS_LOG_FORMAT || (process.stdout.isTTY ? 'pretty' : 'json'),
  write = line => process.stdout.write(line + '\n'),
  now = Date.now,
  base = {}
} = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const make = ctx => {
    const emit = (lvl, msg, fields) => {
      if (LEVELS[lvl] < min) return;
      const rec = { ts: new Date(now()).toISOString(), level: lvl, msg, ...redact({ ...ctx, ...fields }) };
      try { write(format === 'pretty' ? pretty(rec) : JSON.stringify(rec)); } catch { /* журнал не роняет сервер */ }
    };
    return {
      debug: (msg, fields) => emit('debug', msg, fields),
      info: (msg, fields) => emit('info', msg, fields),
      warn: (msg, fields) => emit('warn', msg, fields),
      error: (msg, fields) => emit('error', msg, fields),
      fatal: (msg, fields) => emit('fatal', msg, fields),
      /** Журнал с постоянными полями: смена, подключение, запрос */
      child: more => make({ ...ctx, ...more }),
      enabled: lvl => LEVELS[lvl] >= min
    };
  };
  return make(base);
}

/** Журнал, который ничего не пишет (тесты, модули без журнала) */
export const silentLogger = createLogger({ level: 'fatal', write: () => {} });
