import { describe, it, expect, afterEach, vi } from 'vitest';
// @ts-expect-error: серверные модули — JS без типов
import { hashPassword } from '../../../server/auth.mjs';
// @ts-expect-error
import { openStore } from '../../../server/store.mjs';
// @ts-expect-error
import { createApp } from '../../../server/app.mjs';
import { ShiftEngine } from '../../engine/ShiftEngine';
import {
  ServerLink, createRoom, login, fetchShifts, fetchShift, fetchShiftTimeline, fetchShiftFile, resumeShift,
  loadLastRoom, saveLastRoom, loadResumePreference, saveResumePreference
} from '../serverLink';
import { SVO_STAND_GROUPS } from '../../constants';

const S1 = SVO_STAND_GROUPS.B[0];
const task = {
  id: 'T-CLIENT-ARC', standId: S1, standLabel: `Стоянка ${S1.replace('STAND_', '')}`, aircraftType: 'Airbus A320neo', categoryCode: 'B1',
  categoryLabel: 'ОТО', priority: 'URGENT', status: 'QUEUED', crew: [], arrivedCount: 0, maxEtaMinutes: 12, slaLimitMinutes: 15, withinSla: true,
  createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40, requiredCrew: [{ categoryCode: 'B1', count: 1 }]
};

describe('архив смен: клиент против настоящего сервера', () => {
  let app: any;
  afterEach(async () => { await app?.close(); app = null; vi.unstubAllGlobals(); });

  const start = async () => {
    const store = openStore();
    store.putUser('dispatcher', hashPassword('pw'), 'DISPATCHER');
    app = createApp({ store, engineerPin: '1111', secret: 's', openStand: true, publishMs: 50,
      // Стенд Шереметьево: стоянки SVO_STAND_GROUPS есть только на этой схеме. Полный автомат для бригады
      createEngine: () => { const e = new ShiftEngine({ airfieldMode: 'SVO' }); e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } }); return e; },
      restoreEngine: (s: any) => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1');
    return `http://127.0.0.1:${port}/`;
  };
  const until = async (pred: () => boolean, ms = 3000) => {
    const t0 = Date.now();
    while (!pred()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 10)); }
  };

  it('смена с вызовом закрывается, видна в архиве, продолжается; прошлая открывается по подсказке', async () => {
    const base = await start();
    const a = await createRoom(base);
    if (!a.ok) throw new Error('смена не началась');
    const got: Record<string, any>[] = [];
    const link = new ServerLink(a.session, { onMessage: m => got.push(m) }, base);
    await until(() => link.status === 'open');
    link.send({ t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task } });
    await until(() => got.some(m => m.t === 'ack' && m.id === 1 && m.ok));
    link.close();

    // закрыта по простою (вкладку закрыли)
    const code = a.session.room!;
    app.rooms.close(code, 'idle');

    // подсказка «прошлая — эта»: смена поднимается под тем же кодом, вызов на месте
    const resumed = await createRoom(base, code);
    if (!resumed.ok) throw new Error('смена не поднялась');
    expect(resumed.session).toMatchObject({ resumed: 'archive', resumedFrom: code, room: code });
    expect(app.rooms.get(code).host.engine.getState().tasks.map((t: any) => t.id)).toContain('T-CLIENT-ARC');

    // завершили кнопкой: смена в архиве; смотрит её диспетчер из новой смены
    app.rooms.close(code, 'closed_by_desk');
    const b = await createRoom(base);
    if (!b.ok) throw new Error('новая смена не началась');
    expect(b.session.room).not.toBe(code);

    // архив: список, одна смена с вызовами, лента, файлы
    const list = await fetchShifts(b.session, 10, base);
    expect(list.map(s => s.code)).toContain(code);
    expect(list[0].summary?.tasks.total).toBe(1);
    const one = await fetchShift(b.session, code, base);
    expect(one?.tasks.map(t => t.id)).toEqual(['T-CLIENT-ARC']);
    expect(one?.resumable).toBe(true);
    expect((await fetchShiftTimeline(b.session, code, 100, base)).some(r => /Вызов/.test(r.summary))).toBe(true);
    const json = JSON.parse(await (await fetchShiftFile(b.session, code, 'export', base))!.text());
    expect(json.format).toBe('lineops-shift-archive');
    expect((await (await fetchShiftFile(b.session, code, 'csv', base))!.text()).split('\n').length).toBeGreaterThan(2);
    expect(await fetchShift(b.session, 'ZZZZ', base)).toBeNull();

    // ручное продолжение из архива
    const c = await resumeShift(b.session, code, base);
    expect(c.ok && c.session.resumedFrom).toBe(code);
    expect(await resumeShift(b.session, 'ZZZZ', base)).toEqual({ ok: false, reason: 'not_found' });
  });

  it('вход по паролю принимает подсказку resume; без архива и с неверной — начинает новую', async () => {
    const base = await start();
    const a = await createRoom(base);
    if (!a.ok) throw new Error('нет смены');
    app.rooms.close(a.session.room, 'idle'); // пустая смена: продолжать нечего
    const l = await login('dispatcher', 'pw', base, undefined, a.session.room);
    expect(l.ok && l.session.resumed).toBeUndefined();
    expect(l.ok && l.session.room).not.toBe(a.session.room);
  });

  it('память места: код прошлой смены и настройка «продолжать» переживают перезапуск; по умолчанию продолжать', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
    expect(loadLastRoom()).toBeNull();
    saveLastRoom('K7Q2');
    expect(loadLastRoom()).toBe('K7Q2');
    saveLastRoom(null);
    expect(loadLastRoom()).toBeNull();
    expect(loadResumePreference()).toBe(true);
    saveResumePreference(false);
    expect(loadResumePreference()).toBe(false);
    saveResumePreference(true);
    expect(loadResumePreference()).toBe(true);
  });
});
