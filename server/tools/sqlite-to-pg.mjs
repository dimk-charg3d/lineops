#!/usr/bin/env node
/**
 * Перенос базы LineOps из SQLite в PostgreSQL.
 *
 *   node server/tools/sqlite-to-pg.mjs --sqlite /data/lineops.db --pg postgres://user:pass@host/db [--dry-run] [--force]
 *
 * Что переносится: users, rooms, events, commands, decisions, snapshots, meta, tg_links, tg_msgs.
 * Идентификаторы журналов сохраняются, счётчики BIGSERIAL после переноса выставляются на максимум.
 * Секрет подписи токенов (meta.token_secret) и PIN инженеров переезжают вместе с таблицей meta,
 * поэтому выданные токены и привязки Telegram продолжают работать.
 *
 * Безопасность: SQLite открывается только на чтение, перенос идёт одной транзакцией
 * (при ошибке в PostgreSQL ничего не остаётся). Если в таблицах PostgreSQL уже есть данные,
 * скрипт отказывается работать без --force. Исходный файл SQLite не меняется и остаётся для отката.
 */
import { DatabaseSync } from 'node:sqlite';
import { openPgStore } from '../pgStore.mjs';

let pgMod;
async function getPg() {
  if (!pgMod) {
    const mod = await import('pg');
    pgMod = mod.default || mod;
  }
  return pgMod;
}

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = name => args.includes(`--${name}`);

/** Таблица → столбцы в порядке вставки; jsonb — столбцы с JSON, bool — столбцы 0/1 → boolean */
const TABLES = [
  { name: 'users', cols: ['login', 'pass_hash', 'role'] },
  { name: 'rooms', cols: ['code', 'created_at', 'last_desk_at', 'closed_at', 'close_reason', 'summary', 'owner'], jsonb: ['summary'] },
  { name: 'events', cols: ['id', 'ts', 'actor', 'type', 'data', 'room'], jsonb: ['data'], serial: true },
  { name: 'commands', cols: ['id', 'ts', 'sim_sec', 'actor', 'role', 'type', 'payload', 'room'], jsonb: ['payload'], serial: true },
  { name: 'decisions', cols: ['id', 'ts', 'sim_sec', 'task_id', 'stand', 'priority', 'eta_min', 'intuitive_eta_min', 'audit_ok', 'data', 'room'], jsonb: ['data'], bool: ['audit_ok'], serial: true },
  { name: 'snapshots', cols: ['id', 'ts', 'sim_sec', 'data', 'room'], jsonb: ['data'], serial: true },
  { name: 'meta', cols: ['key', 'value'] },
  { name: 'tg_links', cols: ['chat_id', 'kind', 'worker_id', 'title', 'linked_at', 'room'] },
  { name: 'tg_msgs', cols: ['chat_id', 'message_id'] },
  {
    name: 'chat_messages',
    cols: ['id', 'room', 'sender_id', 'sender_name', 'sender_role', 'stand', 'tail', 'recipient_id', 'text', 'photo_url', 'video_url', 'file_url', 'file_name', 'file_size', 'audio_url', 'audio_duration', 'transcription', 'created_at']
  }
];

/** Копирует таблицы из SQLite в PostgreSQL. Возвращает число строк по таблицам. */
export async function migrateSqliteToPg({ sqlitePath, pgUrl, dryRun = false, force = false, log = () => {} }) {
  const src = new DatabaseSync(sqlitePath, { readOnly: true });
  const counts = {};
  const existing = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
  // Схему в PostgreSQL создаёт сам адаптер (версионные миграции): открываем и закрываем хранилище
  if (!dryRun) { const s = await openPgStore(pgUrl); await s.close(); }
  const pg = await getPg();
  const pool = new pg.Pool({ connectionString: pgUrl, max: 1 });
  const client = await pool.connect();
  try {
    if (!dryRun) {
      if (!force) {
        for (const t of TABLES) {
          const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${t.name}`);
          if (rows[0].n > 0) throw new Error(`В PostgreSQL уже есть данные (${t.name}: ${rows[0].n}). Остановите перенос или добавьте --force`);
        }
      }
      await client.query('BEGIN');
      if (force) for (const t of [...TABLES].reverse()) await client.query(`DELETE FROM ${t.name}`);
    }
    for (const t of TABLES) {
      if (!existing.has(t.name)) { counts[t.name] = 0; continue; }
      const have = src.prepare(`PRAGMA table_info(${t.name})`).all().map(c => c.name);
      const cols = t.cols.filter(c => have.includes(c));               // старые базы могли не иметь столбца room
      const rows = src.prepare(`SELECT ${cols.join(', ')} FROM ${t.name}${t.serial ? ' ORDER BY id' : ''}`).all();
      counts[t.name] = rows.length;
      if (dryRun || rows.length === 0) continue;
      const ph = cols.map((c, i) => `$${i + 1}${t.jsonb?.includes(c) ? '::jsonb' : ''}`).join(', ');
      const sql = `INSERT INTO ${t.name} (${cols.join(', ')}) VALUES (${ph})`;
      for (const r of rows) {
        const vals = cols.map(c => {
          let v = r[c];
          if (t.name === 'chat_messages' && c === 'text') v = v ?? '';
          if (v == null) return null;
          if (t.bool?.includes(c)) return !!v;
          if (typeof v === 'bigint') return Number(v);
          // Зашифрованное значение (seal.mjs) в jsonb идёт как JSON-строка; расшифровывает его сервер своим ключом
          if (t.jsonb?.includes(c) && typeof v === 'string' && v.startsWith('enc1:')) return JSON.stringify(v);
          return v;
        });
        await client.query(sql, vals);
      }
      if (t.serial) await client.query(`SELECT setval(pg_get_serial_sequence('${t.name}', 'id'), (SELECT COALESCE(MAX(id), 1) FROM ${t.name}))`);
      log(`${t.name}: ${rows.length}`);
    }
    if (!dryRun) {
      // Проверка: числа строк в PostgreSQL должны совпасть с исходными
      for (const t of TABLES) {
        const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${t.name}`);
        if (rows[0].n !== counts[t.name]) throw new Error(`Не совпало число строк в ${t.name}: SQLite ${counts[t.name]}, PostgreSQL ${rows[0].n}`);
      }
      await client.query('COMMIT');
    }
  } catch (e) {
    if (!dryRun) await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release(); await pool.end(); src.close();
  }
  return counts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const sqlitePath = opt('sqlite'), pgUrl = opt('pg');
  if (!sqlitePath || !pgUrl) { console.error('Использование: sqlite-to-pg.mjs --sqlite <файл.db> --pg <postgres://…> [--dry-run] [--force]'); process.exit(2); }
  try {
    const counts = await migrateSqliteToPg({ sqlitePath, pgUrl, dryRun: flag('dry-run'), force: flag('force'), log: m => console.log('  ' + m) });
    console.log(flag('dry-run') ? 'Пробный прогон (ничего не записано):' : 'Перенос завершён:', JSON.stringify(counts));
  } catch (e) {
    console.error('Ошибка переноса:', e.message);
    process.exit(1);
  }
}
