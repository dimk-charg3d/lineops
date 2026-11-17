import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
let pg;
try {
  pg = (await import('pg')).default;
} catch {}
import { openStore } from './store.mjs';
import { openPgStore } from './pgStore.mjs';
import { migrateSqliteToPg } from './tools/sqlite-to-pg.mjs';

const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('Перенос SQLite → PostgreSQL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lo-mig-'));
  const file = join(dir, 'lineops.db');
  // Своя схема на каждый прогон: тест не трогает остальные данные в базе и удаляет только её
  const schema = 'mig_' + randomBytes(4).toString('hex');
  const pgUrl = baseUrl + (baseUrl?.includes('?') ? '&' : '?') + 'options=' + encodeURIComponent(`-c search_path=${schema}`);
  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    const admin = new pg.Pool({ connectionString: baseUrl });
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('переносит журналы, снимки, учётные записи и секрет токенов; идентификаторы и порядок сохраняются', async () => {
    const admin = new pg.Pool({ connectionString: baseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();

    const s = openStore(file);
    s.putUser('desk', 'hash1', 'DISPATCHER');
    s.createRoom('R1', 1000);
    const sc = s.scope('R1');
    sc.addEvent(1, 'sys', 'e1', { n: 1 }); sc.addEvent(2, 'sys', 'e2', { n: 2 });
    sc.addCommand(3, 1.5, 'desk', 'DISPATCHER', 'CREATE_CALL', { stand: 'B10' });
    sc.addDecision(4, 2.5, { taskId: 'T1', stand: 'B10', priority: 'AOG', etaMin: 3.4, intuitiveEtaMin: 4.1, auditOk: true, data: { who: 'W1' } });
    sc.saveSnapshot(5, 3.5, { simClockSec: 3.5, tasks: [] });
    const secret = s.secret();
    s.tgLink(77, 'LEAD', null, 'Начальник', 6, 'R1'); s.tgTrack(77, 5); s.tgTrack(77, 6);
    s.close();

    const dry = await migrateSqliteToPg({ sqlitePath: file, pgUrl, dryRun: true });
    expect(dry.events).toBe(2);
    const counts = await migrateSqliteToPg({ sqlitePath: file, pgUrl });
    expect(counts).toMatchObject({ users: 1, rooms: 1, events: 2, commands: 1, decisions: 1, snapshots: 1, tg_links: 1, tg_msgs: 2 });

    const p = await openPgStore(pgUrl);
    expect(p.getUser('desk')).toMatchObject({ passHash: 'hash1', role: 'DISPATCHER' });
    expect(p.secret()).toBe(secret);
    expect(p.openRooms().map(r => r.code)).toEqual(['R1']);
    expect(p.scope('R1').latestSnapshot().snapshot.simClockSec).toBe(3.5);
    expect(p.tgTrail(77)).toEqual([5, 6]);
    const ev = await p.scope('R1').listEvents({});
    expect(ev.map(e => e.type)).toEqual(['e2', 'e1']);
    expect(ev[0].data).toEqual({ n: 2 });
    const [d] = await p.scope('R1').listDecisions({ taskId: 'T1' });
    expect(d).toMatchObject({ taskId: 'T1', auditOk: true, etaMin: 3.4 });
    // новые записи продолжают нумерацию после перенесённых, а не с 1
    p.scope('R1').addEvent(9, 'sys', 'e3');
    await new Promise(r => setTimeout(r, 300));
    const after = await p.scope('R1').listEvents({});
    expect(after[0].type).toBe('e3');
    expect(after[0].id).toBeGreaterThan(ev[0].id);
    await p.close();

    // повторный перенос в непустую базу без --force отказывает
    await expect(migrateSqliteToPg({ sqlitePath: file, pgUrl })).rejects.toThrow(/уже есть данные/);
  });
});
