/**
 * Архив смен: итоги при закрытии, просмотр, лента и выгрузка закрытой смены,
 * продолжение с итогового состояния, «продолжить прошлую по умолчанию».
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { hashPassword } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { summarizeShift, isResumable } from './shiftSummary.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { SVO_STAND_GROUPS } from '../src/constants';

const S1 = SVO_STAND_GROUPS.B[0];
const call = (id, over = {}) => ({
  id, standId: S1, standLabel: `Стоянка ${S1.replace('STAND_', '')}`, aircraftType: 'Airbus A320neo', categoryCode: 'B1',
  categoryLabel: 'ОТО', priority: 'URGENT', status: 'QUEUED', crew: [], arrivedCount: 0, maxEtaMinutes: 12,
  slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40,
  requiredCrew: [{ categoryCode: 'B1', count: 1 }], ...over
});

describe('итоги смены (чистая функция)', () => {
  const t = (over = {}) => ({ id: 'T', standId: 'S1', status: 'COMPLETED', priority: 'URGENT', slaLimitMinutes: 15, createdAtSimSec: 0, defectLabel: 'Шасси', ...over });
  const meta = { createdAt: 0, closedAt: 3_600_000, reason: 'idle', desks: ['dispatcher'], engineers: 2 };

  it('считает вызовы, AOG, отмены, норматив и экономию; отменённые не входят в остальное', () => {
    const state = {
      simClockSec: 5400, airfieldMode: 'SVO', workers: [{ categoryCode: 'B1' }, { categoryCode: 'B1' }, { categoryCode: 'A' }],
      tasks: [t({ id: 'A', status: 'WORKING', arrivedAtSimSec: 300 })],
      allHistoricalTasks: [
        t({ id: 'B', arrivedAtSimSec: 600, priority: 'AOG' }),               // 10 мин: в нормативе
        t({ id: 'C', arrivedAtSimSec: 1200 }),                               // 20 мин: нарушен
        t({ id: 'D', status: 'DISPATCHED', cancelledAtSimSec: 100, cancelReason: 'ложный вызов', arrivedAtSimSec: 50 }),
        t({ id: 'A', status: 'DISPATCHED' })                                 // дубль активного: берётся активный
      ],
      dispatchStats: [{ systemEtaMinutes: 4, intuitiveEtaMinutes: 6, savedMinutes: 2 }, { systemEtaMinutes: 6, intuitiveEtaMinutes: 7, savedMinutes: 1 }]
    };
    const s = summarizeShift(state, meta);
    expect(s.tasks).toMatchObject({ total: 4, completed: 2, cancelled: 1, open: 1, aog: 1, urgent: 2 });
    expect(s.sla).toMatchObject({ arrived: 3, within: 2, pct: 67 });
    expect(s.sla.maxArrivalMin).toBe(20);
    expect(s.algorithm).toMatchObject({ decisions: 2, avgSystemEtaMin: 5, avgIntuitiveEtaMin: 6.5, savedMin: 3 });
    expect(s.crew).toEqual({ b1: 2, b2: 0, a: 1, total: 3 });
    expect(s).toMatchObject({ durationMin: 60, simMin: 90, closedReason: 'idle', people: { desks: ['dispatcher'], engineers: 2 } });
    expect(s.topDefects[0]).toEqual({ name: 'Шасси', count: 3 });
  });

  it('решение MCC в итогах: сколько устранили, отложили, не подтвердилось; кто решал; список отсрочек', () => {
    const state = {
      simClockSec: 3600, workers: [],
      allHistoricalTasks: [
        t({ id: 'R', mcc: { phase: 'DECIDED', decision: 'RECTIFY', decidedBy: 'engineer' } }),
        t({ id: 'D', closure: 'DEFERRED', mcc: { phase: 'DECIDED', decision: 'DEFER', decidedBy: 'chief' } }),
        t({ id: 'N', closure: 'NO_FAULT', mcc: { phase: 'DECIDED', decision: 'NO_FAULT', decidedBy: 'engineer' } }),
        t({ id: 'T', mcc: { phase: 'DECIDED', decision: 'RECTIFY', decidedBy: 'timeout' } })
      ],
      deferredDefects: [{ id: 'DD-0001', taskId: 'D', standLabel: 'Стоянка 104', tailNumber: 'RA-73001', defectLabel: 'Шасси', mel: 'C', melRef: '32-41-01', dueAtMs: Date.UTC(2026, 10, 17), decidedBy: 'chief' }]
    };
    const s = summarizeShift(state, meta);
    expect(s.mcc).toMatchObject({ reviewed: 4, rectified: 2, deferred: 1, noFault: 1, aog: 0, byLead: 1, byTimeout: 1 });
    expect(s.mcc.deferredList[0]).toMatchObject({ id: 'DD-0001', tail: 'RA-73001', mel: 'C', melRef: '32-41-01', dueAt: '2026-11-17T00:00:00.000Z' });
  });

  it('пустая смена: нулей и null достаточно, без падений', () => {
    const s = summarizeShift({ simClockSec: 0, workers: [] }, { ...meta, desks: undefined, engineers: undefined });
    expect(s.tasks.total).toBe(0);
    expect(s.sla.pct).toBeNull();
    expect(s.algorithm.avgSystemEtaMin).toBeNull();
  });

  it('продолжать по умолчанию можно прерванную смену: недавнюю, не завершённую кнопкой, с вызовами', () => {
    const room = (over = {}) => ({ closedAt: 1_000_000, closeReason: 'idle', summary: { tasks: { total: 3 } }, ...over });
    const now = 1_000_000 + 3_600_000;
    expect(isResumable(room(), now)).toBe(true);
    expect(isResumable(room({ closeReason: 'closed_by_desk' }), now)).toBe(false); // завершили сами — новая
    expect(isResumable(room(), 1_000_000 + 25 * 3_600_000)).toBe(false);            // слишком давно
    expect(isResumable(room({ summary: { tasks: { total: 0 } } }), now)).toBe(false);
    expect(isResumable(room({ closedAt: null }), now)).toBe(false);
    expect(isResumable(null, now)).toBe(false);
  });
});

describe('архив смен через HTTP', () => {
  let app;
  let store;
  let clock = 1_800_000_000_000;
  afterEach(async () => { vi.restoreAllMocks(); await app?.close(); app = null; resetWeatherOverrides(); clock = 1_800_000_000_000; });

  const start = async (opts = {}) => {
    store = openStore();
    store.putUser('dispatcher', hashPassword('pw'), 'DISPATCHER');
    app = createApp({
      store, engineerPin: '4321', secret: 's', openStand: true, now: () => clock,
      // Вызовы в этих тестах — на стоянках Шереметьево (SVO_STAND_GROUPS).
      createEngine: () => new ShiftEngine({ airfieldMode: 'SVO' }), restoreEngine: s => ShiftEngine.restore(s), ...opts
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return `http://127.0.0.1:${port}`;
  };
  const post = (base, path, body, token) => fetch(base + path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
  const get = (base, path, token) => fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const desk = { role: 'DISPATCHER', login: 'dispatcher', workerId: null, send() {} };

  /** Смена с одним вызовом и одной отменой, закрытая по причине reason */
  const shiftWithCalls = async (base, reason = 'closed_by_desk') => {
    const s = await (await post(base, '/api/rooms')).json();
    const room = app.rooms.get(s.room);
    room.host.addClient(desk);
    room.host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T-ARC-1') } });
    room.host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'CREATE_CALL', task: call('T-ARC-2', { standId: SVO_STAND_GROUPS.B[1], standLabel: `Стоянка ${SVO_STAND_GROUPS.B[1].replace('STAND_', '')}` }) } });
    room.host.onMessage(desk, { t: 'cmd', id: 3, cmd: { type: 'CANCEL_CALL', taskId: 'T-ARC-2', reason: 'ложный вызов' } });
    room.host.tick();
    app.rooms.close(s.room, reason);
    return s;
  };

  it('закрытая смена попадает в архив с итогами; список и просмотр требуют входа диспетчерской', async () => {
    const base = await start();
    const s = await shiftWithCalls(base);
    expect((await get(base, '/api/shifts')).status).toBe(401);
    const list = await (await get(base, '/api/shifts', s.token)).json();
    expect(list.map(x => x.code)).toContain(s.room);
    const item = list.find(x => x.code === s.room);
    expect(item).toMatchObject({ closeReason: 'closed_by_desk' });
    expect(item.summary.tasks).toMatchObject({ total: 2, cancelled: 1 });
    expect(item.summary.people.desks).toContain('dispatcher');

    const detail = await (await get(base, `/api/shifts?code=${s.room}`, s.token)).json();
    expect(detail.resumable).toBe(true);
    expect(detail.tasks.map(t => [t.id, t.status])).toEqual(expect.arrayContaining([['T-ARC-2', 'CANCELLED']]));
    expect(detail.tasks.find(t => t.id === 'T-ARC-2').cancelReason).toBe('ложный вызов');
    expect((await get(base, '/api/shifts?code=ZZZZ', s.token)).status).toBe(404);
  });

  it('инженер архив не видит', async () => {
    const base = await start();
    const s = await shiftWithCalls(base);
    const s2 = await (await post(base, '/api/rooms')).json();
    const room = app.rooms.get(s2.room);
    const wid = room.host.workerList()[0].id;
    const e = await (await post(base, '/api/login', { login: wid, password: '4321', room: s2.room })).json();
    expect(e.role).toBe('ENGINEER');
    expect((await get(base, '/api/shifts', e.token)).status).toBe(401);
    void s;
  });

  it('лента и выгрузка закрытой смены: события, команды, решения и вызовы одним файлом', async () => {
    const base = await start();
    const s = await shiftWithCalls(base);
    const tl = await (await get(base, `/api/shifts/timeline?code=${s.room}&format=json`, s.token)).json();
    expect(tl.room).toBe(s.room);
    expect(tl.items.some(i => /CANCEL_CALL|отмен/i.test(JSON.stringify(i)))).toBe(true);
    const csv = await (await get(base, `/api/shifts/timeline?code=${s.room}&format=csv`, s.token)).text();
    expect(csv.split('\n').length).toBeGreaterThan(3);

    const res = await get(base, `/api/shifts/export?code=${s.room}`, s.token);
    expect(res.headers.get('content-disposition')).toContain(`lineops-shift-${s.room}.json`);
    const bundle = await res.json();
    expect(bundle).toMatchObject({ format: 'lineops-shift-archive', version: 1, shift: { code: s.room } });
    expect(bundle.commands.map(c => c.type)).toEqual(expect.arrayContaining(['CREATE_CALL', 'CANCEL_CALL']));
    expect(bundle.events.some(e => e.type === 'room_closed')).toBe(true);
    expect(bundle.tasks.length).toBe(2);
    expect((await get(base, '/api/shifts/export?code=ZZZZ', s.token)).status).toBe(404);
  });

  it('IP операторов в выгрузке и журнале отдаются только начальнику-аудитору (chief)', async () => {
    const base = await start();
    store.putUser('chief', hashPassword('pw'), 'SHIFT_LEAD');
    const s = await shiftWithCalls(base);

    // Обычный диспетчер: в выгрузке есть событие входа, но без IP
    const bundle = await (await get(base, `/api/shifts/export?code=${s.room}`, s.token)).json();
    const login = bundle.events.find(e => e.type === 'login');
    expect(login).toBeTruthy();
    expect('ip' in login.data).toBe(false);

    // Живой журнал диспетчера — тоже без IP ни в одном событии
    const cur = await (await post(base, '/api/rooms')).json();
    const jr = await (await get(base, '/api/journal', cur.token)).json();
    expect(jr.every(e => !(e.data && 'ip' in e.data))).toBe(true);

    // chief (аудитор) IP видит
    const ch = await (await post(base, '/api/login', { login: 'chief', password: '' })).json();
    const asChief = await (await get(base, `/api/shifts/export?code=${s.room}`, ch.token)).json();
    expect('ip' in asChief.events.find(e => e.type === 'login').data).toBe(true);
  });

  it('продолжить смену вручную: новая смена с тем же состоянием, старая остаётся в архиве', async () => {
    const base = await start();
    const s = await shiftWithCalls(base, 'idle');
    const cur = await (await post(base, '/api/rooms')).json(); // текущая смена того, кто смотрит архив
    const r = await post(base, '/api/shifts/resume', { code: s.room }, cur.token);
    expect(r.status).toBe(200);
    const nx = await r.json();
    expect(nx).toMatchObject({ resumed: 'archive', resumedFrom: s.room, role: 'DISPATCHER' });
    expect(nx.room).not.toBe(s.room);
    const live = app.rooms.get(nx.room).host.engine.getState();
    expect(live.tasks.map(t => t.id)).toContain('T-ARC-1');
    expect(live.allHistoricalTasks.some(t => t.id === 'T-ARC-2' && t.cancelReason === 'ложный вызов')).toBe(true);
    // старая смена по-прежнему в архиве, и событие о продолжении записано в журнал новой
    expect((await (await get(base, '/api/shifts', nx.token)).json()).some(x => x.code === s.room)).toBe(true);
    expect(store.listEvents({ room: nx.room }).some(e => e.type === 'shift_resumed' && e.data.from === s.room)).toBe(true);
    expect((await post(base, '/api/shifts/resume', { code: 'ZZZZ' }, cur.token)).status).toBe(404);
  });

  it('по умолчанию открывается прошлая смена этого места: прерванная продолжается, завершённая кнопкой и давняя — нет', async () => {
    const base = await start();
    // прерванная (вкладку закрыли): продолжается с вызовами
    const a = await shiftWithCalls(base, 'idle');
    const resumed = await (await post(base, '/api/rooms', { resume: a.room })).json();
    expect(resumed).toMatchObject({ resumed: 'archive', resumedFrom: a.room });
    expect(app.rooms.get(resumed.room).host.engine.getState().tasks.map(t => t.id)).toContain('T-ARC-1');
    // та же смена ещё идёт: открывается она сама
    const again = await (await post(base, '/api/rooms', { resume: resumed.room })).json();
    expect(again).toMatchObject({ resumed: 'live', room: resumed.room });
    // завершена кнопкой «Завершить»: следующая начинается заново
    const b = await shiftWithCalls(base, 'closed_by_desk');
    const fresh = await (await post(base, '/api/rooms', { resume: b.room })).json();
    expect(fresh.resumed).toBeUndefined();
    expect(app.rooms.get(fresh.room).host.engine.getState().tasks).toHaveLength(0);
    // слишком давно
    const c = await shiftWithCalls(base, 'idle');
    clock += 25 * 3_600_000;
    expect((await (await post(base, '/api/rooms', { resume: c.room })).json()).resumed).toBeUndefined();
    // мусор в подсказке не ломает вход (на адрес — не больше трёх открытых смен: закрываем лишние)
    for (const code of [resumed.room, fresh.room]) app.rooms.close(code, 'closed_by_desk');
    expect((await post(base, '/api/rooms', { resume: '???' })).status).toBe(200);
  });

  it('вход по паролю тоже умеет «продолжить прошлую»: смена поднимается под тем же кодом', async () => {
    const base = await start();
    const a = await shiftWithCalls(base, 'idle');
    // закрытая смена по явному коду — отказ: явный код только для идущей
    expect((await post(base, '/api/login', { login: 'dispatcher', password: 'pw', room: a.room })).status).toBe(410);
    const l = await (await post(base, '/api/login', { login: 'dispatcher', password: 'pw', resume: a.room })).json();
    expect(l).toMatchObject({ resumed: 'archive', resumedFrom: a.room, room: a.room });
    // теперь она снова идёт — в неё можно войти по коду
    expect((await post(base, '/api/login', { login: 'dispatcher', password: 'pw', room: a.room })).status).toBe(200);
  });

  it('в архиве остаётся не больше archiveKeep смен: старшие удаляются целиком', async () => {
    const base = await start({ archiveKeep: 2, maxRooms: 10 });
    const codes = [];
    for (let i = 0; i < 4; i++) { codes.push((await shiftWithCalls(base)).room); clock += 1000; }
    const s = await (await post(base, '/api/rooms')).json();
    const list = await (await get(base, '/api/shifts', s.token)).json();
    expect(list.map(x => x.code)).toEqual([codes[3], codes[2]]);
    expect((await get(base, `/api/shifts?code=${codes[0]}`, s.token)).status).toBe(404);
    expect(store.listEvents({ room: codes[0] })).toHaveLength(0);
  });
});
