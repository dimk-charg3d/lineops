/**
 * Зашифровать записи, уже лежащие в SQLite открытым текстом (после включения LINEOPS_DATA_KEY
 * новые записи шифруются сами, а старые остаются как были).
 *
 *   LINEOPS_DATA_KEY=… node server/tools/seal-existing.mjs --sqlite /data/lineops.db [--dry-run]
 *
 * Сервер на время работы остановить, копию базы сделать заранее. В конце выполняются
 * checkpoint WAL и VACUUM: без них старые открытые страницы остались бы в файле.
 * Для PostgreSQL новые записи шифруются сами; старые перепишите тем же путём:
 * перенесите базу скриптом sqlite-to-pg.mjs после шифрования SQLite.
 */
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createSealer, isSealed } from '../seal.mjs';

const COLUMNS = [
  { table: 'events', key: 'id', col: 'data', label: 'events.data' },
  { table: 'commands', key: 'id', col: 'payload', label: 'commands.payload' },
  { table: 'decisions', key: 'id', col: 'data', label: 'decisions.data' },
  { table: 'snapshots', key: 'id', col: 'data', label: 'snapshots.data' },
  { table: 'tg_links', key: 'chat_id', col: 'title', label: 'tg_links.title' },
  { table: 'meta', key: 'key', col: 'value', label: 'meta.value' }
];

export function sealExisting(file, sealer, { dryRun = false } = {}) {
  if (!sealer.enabled) throw new Error('Не задан LINEOPS_DATA_KEY: нечем шифровать');
  const db = new DatabaseSync(file);
  const counts = {};
  try {
    db.exec('BEGIN');
    for (const { table, key, col, label } of COLUMNS) {
      const rows = db.prepare(`SELECT ${key} AS k, ${col} AS v FROM ${table} WHERE ${col} IS NOT NULL`).all();
      const upd = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${key} = ?`);
      let n = 0;
      for (const r of rows) {
        if (isSealed(r.v)) continue;
        n++;
        if (!dryRun) upd.run(sealer.seal(String(r.v), label), r.k);
      }
      counts[`${table}.${col}`] = n;
    }
    db.exec(dryRun ? 'ROLLBACK' : 'COMMIT');
    if (!dryRun) {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      db.exec('VACUUM');
    }
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* уже закрыта */ }
    throw e;
  } finally {
    db.close();
  }
  return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = n => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
  const file = arg('sqlite');
  if (!file) { console.error('Использование: LINEOPS_DATA_KEY=… node server/tools/seal-existing.mjs --sqlite файл.db [--dry-run]'); process.exit(2); }
  const dry = process.argv.includes('--dry-run');
  const counts = sealExisting(file, createSealer(process.env.LINEOPS_DATA_KEY), { dryRun: dry });
  console.log(dry ? 'Пробный прогон (ничего не записано), открытых записей:' : 'Зашифровано записей:', JSON.stringify(counts));
}
