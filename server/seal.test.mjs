import { describe, it, expect } from 'vitest';
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSealer, deriveKey, isSealed } from './seal.mjs';
import { openStore } from './store.mjs';
import { sealExisting } from './tools/seal-existing.mjs';

const KEY = 'a'.repeat(64);

describe('шифрование данных в базе', () => {
  it('туда и обратно; без ключа значения идут как есть', () => {
    const s = createSealer(KEY);
    const t = s.seal('Иванов И. И., B1', 'x.y');
    expect(isSealed(t)).toBe(true);
    expect(t).not.toContain('Иванов');
    expect(s.open(t, 'x.y')).toBe('Иванов И. И., B1');
    // каждый раз другой IV: два шифрования одного текста не совпадают
    expect(s.seal('Иванов И. И., B1', 'x.y')).not.toBe(t);
    const off = createSealer(null);
    expect(off.enabled).toBe(false);
    expect(off.seal('открыто', 'x.y')).toBe('открыто');
    expect(off.open('обычная строка', 'x.y')).toBe('обычная строка');
  });

  it('подмена, чужое поле и неверный ключ не расшифровываются; потерянный ключ даёт понятную ошибку', () => {
    const s = createSealer(KEY);
    const t = s.seal('секрет', 'snapshots.data');
    expect(() => s.open(t, 'commands.payload')).toThrow(/подменена|неверный ключ/);
    const raw = Buffer.from(t.slice(5), 'base64url');
    raw[raw.length - 1] ^= 1;
    expect(() => s.open('enc1:' + raw.toString('base64url'), 'snapshots.data')).toThrow(/не удалось расшифровать/);
    expect(() => createSealer('b'.repeat(64)).open(t, 'snapshots.data')).toThrow(/не удалось расшифровать/);
    expect(() => createSealer(null).open(t, 'snapshots.data')).toThrow(/LINEOPS_DATA_KEY не задан/);
  });

  it('ключ: 64 шестнадцатеричных знака или фраза от 16 знаков, короче нельзя', () => {
    expect(deriveKey(KEY)).toHaveLength(32);
    expect(deriveKey('длинная парольная фраза для базы')).toHaveLength(32);
    expect(deriveKey('')).toBeNull();
    expect(() => deriveKey('короткий')).toThrow(/64 шестнадцатеричных/);
  });

  it('SQLite: в файле базы нет открытого текста, а читается всё как прежде', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lineops-seal-'));
    const file = join(dir, 'db.sqlite');
    try {
      const sealer = createSealer(KEY);
      const store = openStore(file, { sealer });
      store.addEvent(1, 'chief', 'login', { fio: 'Петров Пётр Петрович' }, 'K7Q2');
      store.addCommand(2, 0, 'chief', 'SHIFT_LEAD', 'CREATE_CALL', { task: { standLabel: 'Стоянка 115' } }, 'K7Q2');
      store.addDecision(3, 0, { taskId: 'T1', stand: '115', priority: 'AOG', etaMin: 4.2, data: { crew: ['Сидоров С. С.'] } }, 'K7Q2');
      store.saveSnapshot(4, 0, { workers: [{ name: 'Кузнецов К. К.' }] }, 20, 'K7Q2');
      store.tgLink(77, 'WORKER', 'w-b1-01', 'Фёдоров Фёдор', 5, 'K7Q2');
      store.setMeta('engineer_pin', 'pin-секрет');
      const tokenSecret = store.secret();
      expect(store.listEvents({ room: 'K7Q2' })[0].data.fio).toBe('Петров Пётр Петрович');
      expect(store.listCommands({ room: 'K7Q2' })[0].payload.task.standLabel).toBe('Стоянка 115');
      expect(store.listDecisions({ room: 'K7Q2' })[0].data.crew[0]).toBe('Сидоров С. С.');
      expect(store.latestSnapshot('K7Q2').snapshot.workers[0].name).toBe('Кузнецов К. К.');
      expect(store.tgLinks()[0].title).toBe('Фёдоров Фёдор');
      expect(store.getMeta('engineer_pin')).toBe('pin-секрет');
      store.close();

      const bytes = readFileSync(file).toString('latin1');
      const wal = (() => { try { return readFileSync(file + '-wal').toString('latin1'); } catch { return ''; } })();
      for (const plain of ['Петров', 'Стоянка 115', 'Сидоров', 'Кузнецов', 'Фёдоров', 'pin-секрет', tokenSecret]) {
        const needle = Buffer.from(plain, 'utf8').toString('latin1');
        expect(bytes.includes(needle) || wal.includes(needle), plain).toBe(false);
      }

      // тот же файл с тем же ключом читается, без ключа сервер сразу падает с понятной ошибкой
      const again = openStore(file, { sealer });
      expect(again.latestSnapshot('K7Q2').snapshot.workers[0].name).toBe('Кузнецов К. К.');
      again.close();
      const nokey = openStore(file);
      expect(() => nokey.latestSnapshot('K7Q2')).toThrow(/LINEOPS_DATA_KEY не задан/);
      nokey.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('база, созданная без шифрования, читается после включения ключа; новые записи шифруются', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lineops-seal-'));
    const file = join(dir, 'db.sqlite');
    try {
      const plain = openStore(file);
      plain.saveSnapshot(1, 0, { old: 'прежний снимок' }, 20, 'R1');
      plain.close();
      const sealed = openStore(file, { sealer: createSealer(KEY) });
      expect(sealed.latestSnapshot('R1').snapshot.old).toBe('прежний снимок');
      sealed.saveSnapshot(2, 0, { fresh: 'новый снимок' }, 20, 'R1');
      expect(sealed.latestSnapshot('R1').snapshot.fresh).toBe('новый снимок');
      sealed.close();
      expect(readFileSync(file).toString('latin1').includes(Buffer.from('новый снимок').toString('latin1'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('утилита шифрует записи старой базы, повторный запуск ничего не меняет, читается ключом', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lineops-seal-'));
    const file = join(dir, 'db.sqlite');
    try {
      const plain = openStore(file);
      plain.addEvent(1, 'chief', 'login', { fio: 'Орлов Олег' }, 'R1');
      plain.saveSnapshot(2, 0, { w: 'Лебедев Лев' }, 20, 'R1');
      plain.tgLink(5, 'LEAD', null, 'Волков Вадим', 3, 'R1');
      plain.close();
      const sealer = createSealer(KEY);
      expect(sealExisting(file, sealer, { dryRun: true })['events.data']).toBe(1);
      expect(readFileSync(file).toString('latin1').includes(Buffer.from('Орлов').toString('latin1'))).toBe(true);
      const done = sealExisting(file, sealer);
      expect(done['events.data'] + done['snapshots.data'] + done['tg_links.title']).toBe(3);
      expect(sealExisting(file, sealer)['events.data']).toBe(0);
      const bytes = readFileSync(file).toString('latin1');
      for (const p of ['Орлов', 'Лебедев', 'Волков']) expect(bytes.includes(Buffer.from(p).toString('latin1')), p).toBe(false);
      const store = openStore(file, { sealer });
      expect(store.listEvents({ room: 'R1' })[0].data.fio).toBe('Орлов Олег');
      expect(store.latestSnapshot('R1').snapshot.w).toBe('Лебедев Лев');
      expect(store.tgLinks()[0].title).toBe('Волков Вадим');
      store.close();
      expect(() => sealExisting(file, createSealer(null))).toThrow(/LINEOPS_DATA_KEY/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
