import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { WebSocket } from 'ws';
import { hashPassword, signToken, verifyPassword, verifyToken } from './auth.mjs';
import { ShiftHost, ROLES } from './host.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { SVO_STAND_GROUPS } from '../src/constants';
const S1 = SVO_STAND_GROUPS.B[0];
const S1_LABEL = S1.replace('STAND_', '');
import { parseMetarWeather } from '../src/core/weather';

const mulberry = (seed) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const call = (id, over = {}) => ({
  id, standId: S1, standLabel: `Стоянка ${S1_LABEL}`, aircraftType: 'Airbus A320neo', categoryCode: 'B1',
  categoryLabel: 'ОТО', priority: 'URGENT', status: 'QUEUED', crew: [], arrivedCount: 0, maxEtaMinutes: 12,
  slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40,
  requiredCrew: [{ categoryCode: 'B1', count: 1 }], ...over
});

const fake = (role, login, workerId = null, deviceId = null) => {
  const c = { role, login, workerId, deviceId, got: [], send(m) { c.got.push(m); } };
  c.last = t => [...c.got].reverse().find(m => m.t === t);
  return c;
};

const setup = (store = openStore()) => {
  let clock = 1_760_000_000_000;
  // Стенд этих тестов — Шереметьево (стоянки из SVO_STAND_GROUPS), автоматическое назначение бригад.
  const mkEngine = () => {
    const e = new ShiftEngine({ now: () => clock, rand: mulberry(3), airfieldMode: 'SVO' });
    e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
    return e;
  };
  const host = new ShiftHost({
    store,
    createEngine: mkEngine,
    restoreEngine: snap => ShiftEngine.restore(snap, { now: () => clock, rand: mulberry(3) }),
    now: () => clock,
    publishMs: 250,
    snapshotMs: 5_000
  });
  const advance = ms => { for (let t = 0; t < ms; t += 100) { clock += 100; host.tick(); } };
  return { host, store, advance };
};

describe('пароли и токены', () => {
  it('пароль проверяется по хэшу, хэш содержит соль', () => {
    const h = hashPassword('секрет');
    expect(h).not.toContain('секрет');
    expect(verifyPassword('секрет', h)).toBe(true);
    expect(verifyPassword('секрет!', h)).toBe(false);
    expect(hashPassword('секрет')).not.toBe(h);
  });
  it('токен: подпись, срок и подделка', () => {
    const t = signToken({ login: 'a', role: 'DISPATCHER' }, 's', 60, 1_000_000);
    expect(verifyToken(t, 's', 1_000_000)?.login).toBe('a');
    expect(verifyToken(t, 'другой', 1_000_000)).toBeNull();
    expect(verifyToken(t, 's', 1_000_000 + 61_000)).toBeNull();
    const [, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ login: 'a', role: 'SHIFT_LEAD', exp: 9e9 })).toString('base64url');
    expect(verifyToken(`${forged}.${sig}`, 's', 1_000_000)).toBeNull();
    expect(verifyToken(undefined, 's')).toBeNull();
  });
});

describe('хост смены: ядро на сервере', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(5)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('часы идут без единого подключения: вкладку можно закрыть', () => {
    const { host, advance } = setup();
    advance(2000);
    expect(host.engine.getState().simClockSec).toBeCloseTo(10, 5);
  });

  it('диспетчерская получает состояние целиком, инженер — только своё', () => {
    const { host } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    expect(desk.last('ack')).toEqual({ t: 'ack', id: 1, ok: true });
    const state = desk.last('state').state;
    const task = state.tasks.find(t => t.id === 'T1');
    expect(task.status).toBe('DISPATCHED');

    const me = task.crew[0].workerId;
    const eng = fake(ROLES.ENGINEER, me, me);
    host.addClient(eng);
    const view = eng.last('snapshot');
    expect(view.workers.map(w => w.id)).toEqual([me]);
    expect(view.tasks.map(t => t.id)).toEqual(['T1']);
    expect(view.workers[0].pathWaypoints?.length).toBeGreaterThan(0); // актуальный маршрут
    expect(eng.last('host')).toEqual({ t: 'host', online: true });
  });

  it('выбрать человека вместо предложения системы может только начальник смены', () => {
    const { host } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    const lead = fake(ROLES.SHIFT_LEAD, 'c');
    host.addClient(desk);
    host.addClient(lead);
    const free = host.engine.getState().workers.find(w => w.categoryCode === call('X').categoryCode).id;
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: { ...call('P1'), pinnedWorkerId: free, overrideReason: 'причина' } } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'shift_lead_only' });
    host.onMessage(lead, { t: 'cmd', id: 2, cmd: { type: 'CREATE_CALL', task: { ...call('P2'), pinnedWorkerId: free, overrideReason: 'причина' } } });
    expect(lead.last('ack')).toMatchObject({ ok: true });
    expect(host.engine.getState().tasks.find(t => t.id === 'P2').overrideReason).toBe('причина');
  });

  it('тяжёлые части снимка: история не чаще раза в 3 с, схема и маршруты закрытых уведомлений — только когда нужны', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    expect(desk.last('state').state.allHistoricalTasks).toBeDefined();    // первый снимок — целиком
    expect(desk.last('state').state.customElements).toBeDefined();
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const states = () => desk.got.filter(m => m.t === 'state');
    expect(states().at(-1).state.tasks.map(t => t.id)).toContain('T1');   // сам вызов виден сразу
    expect(states().at(-1).state.customElements).toBeUndefined();
    const from = states().length;
    advance(2000);
    expect(states().slice(from).filter(m => m.state.allHistoricalTasks)).toHaveLength(0);
    advance(1500);
    const withHistory = states().slice(from).filter(m => m.state.allHistoricalTasks);
    expect(withHistory).toHaveLength(1);                                  // новый вызов дошёл до истории
    expect(withHistory[0].state.allHistoricalTasks.map(t => t.id)).toContain('T1');
    const later = states().length;
    advance(10_000);
    expect(states().slice(later).filter(m => m.state.allHistoricalTasks)).toHaveLength(0);   // без перемен тяжёлого не шлём
  });

  it('клиенту с медленной связью снимки не копятся: пропускаем, а догнал — сразу свежий, даже на паузе', () => {
    const { host, advance } = setup();
    const slow = fake(ROLES.DISPATCHER, 's');
    const fast = fake(ROLES.DISPATCHER, 'f');
    let backlog = false;
    slow.congested = () => backlog;
    host.addClient(slow);
    host.addClient(fast);
    host.onMessage(fast, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    advance(500);
    const count = c => c.got.filter(m => m.t === 'state').length;
    const [s0, f0] = [count(slow), count(fast)];
    backlog = true;
    advance(2000);
    expect(count(slow)).toBe(s0);
    expect(count(fast)).toBeGreaterThan(f0);
    host.onMessage(fast, { t: 'cmd', id: 2, cmd: { type: 'SET_PAUSED', paused: true } });
    advance(500);
    backlog = false;
    advance(500);
    expect(count(slow)).toBe(s0 + 1);
    expect(slow.last('state').state.isPaused).toBe(true);
  });

  it('клиент подтверждает снимки: следующий уходит только после подтверждения, потерянное не останавливает экран', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const count = () => desk.got.filter(m => m.t === 'state').length;
    const seenLast = () => host.onMessage(desk, { t: 'seen', rev: desk.last('state').rev });
    seenLast();
    advance(300);
    const c0 = count();
    expect(c0).toBeGreaterThan(1);
    advance(2000);                                  // подтверждения нет: новых снимков нет
    expect(count()).toBe(c0);
    seenLast();
    advance(300);
    expect(count()).toBe(c0 + 1);                   // подтвердил — сразу свежий
    advance(6000);                                  // ответ потерялся: через 5 с снимок всё равно уходит
    expect(count()).toBeGreaterThan(c0 + 1);
  });

  it('между изменениями — короткие такты с координатами; новый вызов — сразу полный снимок', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const ack = () => { const last = [...desk.got].reverse().find(m => m.t === 'state' || m.t === 'tick'); host.onMessage(desk, { t: 'seen', rev: last.rev }); };
    ack();
    const from = desk.got.length;
    for (let i = 0; i < 12; i++) { advance(300); ack(); }
    const sent = desk.got.slice(from);
    const ticks = sent.filter(m => m.t === 'tick');
    expect(ticks.length).toBeGreaterThan(sent.filter(m => m.t === 'state').length);
    expect(JSON.stringify(ticks[0]).length).toBeLessThan(4000);
    const before = desk.got.length;
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'CREATE_CALL', task: call('T2') } });
    expect(desk.got.slice(before).find(m => m.t === 'state').state.tasks.map(t => t.id)).toContain('T2');
  });

  it('маршрут в снимке один раз: у бригады есть, у сотрудника и уведомления восстанавливается клиентом', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    host.onMessage(desk, { t: 'seen', rev: desk.last('state').rev });
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'SET_SPEED', speed: 6 } });
    advance(300);
    const st = desk.last('state').state;
    const t = st.tasks.find(x => x.id === 'T1');
    const me = t.crew[0].workerId;
    expect(st.routesCompact).toBe(true);
    expect(t.crew[0].waypoints.length).toBeGreaterThan(0);
    const w = st.workers.find(x => x.id === me);
    expect(w.pathFromCrew).toBe(true);
    expect(w.pathWaypoints).toBeUndefined();
    expect(st.notifications.filter(n => n.workerId === me).every(n => !n.waypoints?.length)).toBe(true);
  });

  it('старый клиент без подтверждений получает снимки как раньше', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const before = desk.got.filter(m => m.t === 'state').length;
    advance(2000);
    expect(desk.got.filter(m => m.t === 'state').length).toBeGreaterThan(before + 3);
  });

  it('SET_SPEED: применяется и подтверждается мгновенно, рассылая lightweight tick без шторма полных снимков', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    host.onMessage(desk, { t: 'seen', rev: desk.last('state').rev });
    const stateCountBefore = desk.got.filter(m => m.t === 'state').length;

    // Отправляем SET_SPEED
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'SET_SPEED', speed: 20 } });
    expect(desk.last('ack')).toMatchObject({ t: 'ack', id: 2, ok: true });
    expect(host.engine.getState().simSpeed).toBe(20);

    // Сразу после SET_SPEED ушёл lightweight tick с новым speed, а не новый тяжёлый state
    const lastMsg = desk.got.at(-1);
    expect(lastMsg.t).toBe('tick');
    expect(lastMsg.speed).toBe(20);
    expect(desk.got.filter(m => m.t === 'state').length).toBe(stateCountBefore);
  });

  it('на скорости 20x: клиенты получают частые лёгкие такты tickOf, а полные снимки не спамят экран', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const ack = () => {
      const last = [...desk.got].reverse().find(m => m.t === 'state' || m.t === 'tick');
      if (last) host.onMessage(desk, { t: 'seen', rev: last.rev });
    };
    ack();
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'SET_SPEED', speed: 20 } });
    ack();

    const from = desk.got.length;
    // 12 шагов по 300мс = 3.6 сек реального времени, на 20x это 72 секунды симуляции
    for (let i = 0; i < 12; i++) {
      advance(300);
      ack();
    }
    const sent = desk.got.slice(from);
    const ticks = sent.filter(m => m.t === 'tick');
    const states = sent.filter(m => m.t === 'state');

    // На 20x подавляющее большинство сообщений — лёгкие такты (сохраняют 60fps), а не полные снимки
    expect(ticks.length).toBeGreaterThan(states.length);
    expect(states.length).toBeLessThanOrEqual(4); // не чаще ~1.2s интервала
    expect(ticks[0].speed).toBe(20);
  });

  it('адаптивная частота тактов (Adaptive Tick Rate): для медленных клиентов и забитого сокета рейт снижается', () => {
    const { host, advance } = setup();
    const fast = fake(ROLES.DISPATCHER, 'fast');
    const slow = fake(ROLES.DISPATCHER, 'slow');
    const clogged = fake(ROLES.DISPATCHER, 'clogged');

    host.addClient(fast);
    host.addClient(slow);
    host.addClient(clogged);

    // Начальный вызов, чтобы было активное движение бригады
    host.onMessage(fast, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const ack = (c, delay = 0) => {
      const last = [...c.got].reverse().find(m => m.t === 'state' || m.t === 'tick');
      if (last) {
        if (delay > 0) c.sentAt = host.now() - delay;
        host.onMessage(c, { t: 'seen', rev: last.rev });
      }
    };
    ack(fast);
    ack(slow, 600);
    ack(clogged);

    clogged.bufferedAmount = 1024;

    const fromFast = fast.got.length;
    const fromSlow = slow.got.length;
    const fromClogged = clogged.got.length;

    // Шагаем 2500 мс (10 шагов по 250 мс)
    for (let i = 0; i < 10; i++) {
      advance(250);
      ack(fast);
      ack(slow, 600);
      clogged.bufferedAmount = 1024;
      ack(clogged);
    }

    const fastTicks = fast.got.slice(fromFast).filter(m => m.t === 'tick');
    const slowTicks = slow.got.slice(fromSlow).filter(m => m.t === 'tick');
    const cloggedTicks = clogged.got.slice(fromClogged).filter(m => m.t === 'tick');

    // Быстрый клиент получает такты часто (~каждые 250 мс)
    expect(fastTicks.length).toBeGreaterThanOrEqual(7);

    // Медленный клиент и клиент с забитым буфером получают такты со сниженной частотой (~раз в 1000 мс, не чаще 800-1200 мс)
    expect(slowTicks.length).toBeLessThanOrEqual(3);
    expect(slowTicks.length).toBeGreaterThanOrEqual(1);
    expect(cloggedTicks.length).toBeLessThanOrEqual(3);
    expect(cloggedTicks.length).toBeGreaterThanOrEqual(1);
  });

  it('холостой режим: такты не отправляются на паузе и когда координаты и таймеры не изменились', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    const ack = () => {
      const last = [...desk.got].reverse().find(m => m.t === 'state' || m.t === 'tick');
      if (last) host.onMessage(desk, { t: 'seen', rev: last.rev });
    };
    ack();

    // Даём сотрудникам прийти на базу после старта смены
    advance(5000);
    ack();

    // 1. Ставим симуляцию на паузу — такты не должны отправляться
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'SET_PAUSED', paused: true } });
    ack();
    const fromPaused = desk.got.length;
    for (let i = 0; i < 10; i++) {
      advance(250);
      ack();
    }
    const pausedTicks = desk.got.slice(fromPaused).filter(m => m.t === 'tick');
    expect(pausedTicks).toHaveLength(0); // на паузе такты полностью исключены

    // 2. Снимаем с паузы, но сотрудники неподвижны (FREE_STATIONARY без обхода), вызовов нет
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'SET_PAUSED', paused: false } });
    for (const w of host.engine.getState().workers) {
      w.status = 'FREE_STATIONARY';
      w.pathWaypoints = undefined;
    }
    ack();
    advance(250); // отправляется full state со снятием с паузы
    ack();
    const fromIdle = desk.got.length;
    for (let i = 0; i < 10; i++) {
      advance(250);
      ack();
    }
    const idleTicks = desk.got.slice(fromIdle).filter(m => m.t === 'tick');
    expect(idleTicks).toHaveLength(0); // координаты не меняются — такты не шлются
  });

  it('завершённые вызовы не сериализуются повторно в структурных снимках, если клиент их уже видел', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    expect(desk.last('state').state.allHistoricalTasks).toBeDefined();

    // Создаём вызов
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const ack = () => {
      const last = [...desk.got].reverse().find(m => m.t === 'state' || m.t === 'tick');
      if (last) host.onMessage(desk, { t: 'seen', rev: last.rev });
    };
    ack();
    advance(3500); // вызов дошёл до истории
    ack();

    const withHist = desk.got.filter(m => m.t === 'state' && m.state.allHistoricalTasks);
    expect(withHist.length).toBeGreaterThanOrEqual(1);

    // Теперь клиент видел историю. Создаём ещё структурное изменение (изменение погоды)
    const stateCountBefore = desk.got.filter(m => m.t === 'state').length;
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'SET_WEATHER', weather: 'SNOW' } });
    ack();
    advance(500);

    const statesAfter = desk.got.filter(m => m.t === 'state').slice(stateCountBefore);
    expect(statesAfter.length).toBeGreaterThanOrEqual(1);
    // Ни один из новых структурных снимков не сериализует повторно allHistoricalTasks
    for (const s of statesAfter) {
      expect(s.state.allHistoricalTasks).toBeUndefined();
    }
  });

  it('подключённый инженер отвечает сам: автоподтверждения нет, «Принял» проходит', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const me = host.engine.getState().tasks[0].crew[0].workerId;
    const eng = fake(ROLES.ENGINEER, me, me);
    host.addClient(eng);
    advance(5000);
    const n = host.engine.getState().notifications.find(x => x.workerId === me);
    expect(n.status).toBe('SENT');
    host.onMessage(eng, { t: 'respond', notificationId: n.id, accept: true });
    expect(host.engine.getState().notifications.find(x => x.id === n.id).status).toBe('ACCEPTED');
  });

  it('инженер не может управлять сменой и отвечать за другого', () => {
    const { host } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const eng = fake(ROLES.ENGINEER, 'w-x', 'w-b2-12');
    host.addClient(eng);
    host.onMessage(eng, { t: 'cmd', id: 2, cmd: { type: 'SET_PAUSED', paused: true } });
    expect(eng.last('ack')).toMatchObject({ t: 'ack', id: 2, ok: false, error: 'forbidden' });
    const n = host.engine.getState().notifications[0] ?? { id: 'нет' };
    host.onMessage(eng, { t: 'cmd', id: 3, cmd: { type: 'RESPOND', notificationId: n.id, accept: true } });
    expect(eng.last('ack').ok).toBe(false);
  });

  it('отказ после подтверждения: инженер — только от своего принятого вызова', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const me = host.engine.getState().tasks[0].crew[0].workerId;
    const eng = fake(ROLES.ENGINEER, me, me);
    host.addClient(eng);
    advance(500);
    const n = host.engine.getState().notifications.find(x => x.workerId === me);
    // ещё не принят — отказ после подтверждения невозможен
    host.onMessage(eng, { t: 'cmd', id: 2, cmd: { type: 'WITHDRAW', notificationId: n.id } });
    expect(eng.last('ack')).toMatchObject({ t: 'ack', id: 2, ok: false, error: 'not_accepted' });
    host.onMessage(eng, { t: 'respond', notificationId: n.id, accept: true });
    const other = fake(ROLES.ENGINEER, 'w-x', 'w-b2-12');
    host.addClient(other);
    host.onMessage(other, { t: 'cmd', id: 3, cmd: { type: 'WITHDRAW', notificationId: n.id } });
    expect(other.last('ack').error).toBe('not_yours');
    host.onMessage(eng, { t: 'cmd', id: 4, cmd: { type: 'WITHDRAW', notificationId: n.id, reason: 'поломка машины' } });
    expect(eng.last('ack')).toEqual({ t: 'ack', id: 4, ok: true });
    expect(host.engine.getState().tasks[0].crew.some(m => m.workerId === me)).toBe(false);
  });

  it('приоритет: AOG объявляет инженер на своём вызове, снимает к прежнему; чужой вызов и другие уровни ему недоступны', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const task = () => host.engine.getState().tasks.find(t => t.id === 'T1');
    const me = task().crew[0].workerId;
    const eng = fake(ROLES.ENGINEER, me, me);
    host.addClient(eng);
    advance(500);
    const other = fake(ROLES.ENGINEER, 'w-x', 'w-b2-12');
    host.addClient(other);

    // чужому нельзя; своему — только AOG или возврат, не «плановый» из воздуха
    host.onMessage(other, { t: 'cmd', id: 2, cmd: { type: 'SET_PRIORITY', taskId: 'T1', priority: 'AOG' } });
    expect(other.last('ack')).toMatchObject({ ok: false, error: 'not_yours' });
    // до «Принял» — нельзя: непринятый вызов ещё может уйти другому
    const note = () => host.engine.getState().notifications.find(n => n.taskId === 'T1' && n.workerId === me);
    if (note().status === 'SENT') {
      host.onMessage(eng, { t: 'cmd', id: 20, cmd: { type: 'SET_PRIORITY', taskId: 'T1', priority: 'AOG' } });
      expect(eng.last('ack')).toMatchObject({ ok: false, error: 'not_accepted' });
      host.onMessage(eng, { t: 'cmd', id: 21, cmd: { type: 'RESPOND', notificationId: note().id, accept: true } });
    }
    expect(note().status).toBe('ACCEPTED');
    host.onMessage(eng, { t: 'cmd', id: 3, cmd: { type: 'SET_PRIORITY', taskId: 'T1', priority: 'ROUTINE' } });
    expect(eng.last('ack')).toMatchObject({ ok: false, error: 'bad_priority' });
    host.onMessage(eng, { t: 'cmd', id: 4, cmd: { type: 'SET_PRIORITY', taskId: 'нет', priority: 'AOG' } });
    expect(eng.last('ack')).toMatchObject({ ok: false, error: 'unknown_task' });

    // объявил: сервер сам ставит автора и сотрудника, подделать нельзя
    host.onMessage(eng, { t: 'cmd', id: 5, cmd: { type: 'SET_PRIORITY', taskId: 'T1', priority: 'AOG', by: 'DISPATCHER', workerId: 'w-x' } });
    expect(eng.last('ack')).toEqual({ t: 'ack', id: 5, ok: true });
    expect(task()).toMatchObject({ priority: 'AOG', basePriority: 'URGENT' });
    expect(task().priorityLog.at(-1)).toMatchObject({ by: 'ENGINEER', from: 'URGENT', to: 'AOG' });
    expect(eng.last('snapshot').tasks.find(t => t.id === 'T1')).toMatchObject({ priority: 'AOG', basePriority: 'URGENT', aogBy: 'ENGINEER' });

    // снять можно только к прежнему приоритету
    host.onMessage(eng, { t: 'cmd', id: 6, cmd: { type: 'SET_PRIORITY', taskId: 'T1', priority: 'ROUTINE' } });
    expect(eng.last('ack').error).toBe('bad_priority');
    host.onMessage(eng, { t: 'cmd', id: 7, cmd: { type: 'SET_PRIORITY', taskId: 'T1', priority: 'URGENT' } });
    expect(eng.last('ack').ok).toBe(true);
    expect(task().priority).toBe('URGENT');

    // диспетчерская может любой уровень и в обе стороны; автор — DISPATCHER
    host.onMessage(desk, { t: 'cmd', id: 8, cmd: { type: 'SET_PRIORITY', taskId: 'T1', priority: 'ROUTINE', by: 'ENGINEER' } });
    expect(desk.last('ack').ok).toBe(true);
    expect(task().priority).toBe('ROUTINE');
    expect(task().priorityLog.at(-1).by).toBe('DISPATCHER');
    host.onMessage(desk, { t: 'cmd', id: 9, cmd: { type: 'SET_PRIORITY', taskId: 'T1', priority: 'СРОЧНО' } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'bad_command' });
  });

  it('ограничения: для всех, только транспорту или только пешим; стоянка — только для всех', () => {
    const { host } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    const road = { type: 'ADD_CLOSURE', kind: 'ROAD', targets: ['A|B'], label: 'Участок', reason: 'ремонт покрытия' };
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { ...road, for: 'ВСЕМ' } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'bad_command' });
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { ...road, for: 'VEHICLE' } });
    expect(desk.last('ack').ok).toBe(true);
    host.onMessage(desk, { t: 'cmd', id: 3, cmd: { ...road, for: 'WALK' } });
    expect(desk.last('ack').ok).toBe(true);
    const stand = host.engine.getStands()[0].id;
    host.onMessage(desk, { t: 'cmd', id: 4, cmd: { type: 'ADD_CLOSURE', kind: 'STAND', targets: [stand], label: 'Стоянка', reason: 'разлив топлива', for: 'WALK' } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'bad_command' });
    host.onMessage(desk, { t: 'cmd', id: 5, cmd: { type: 'ADD_CLOSURE', kind: 'STAND', targets: [stand], label: 'Стоянка', reason: 'разлив топлива' } });
    expect(desk.last('ack').ok).toBe(true);
  });

  it('ЧС: объявляет диспетчерская, зона проверяется; инженер отмечается только за себя и видит только своё', () => {
    const { host } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'DECLARE_EMERGENCY', kind: 'METEOR', zone: { kind: 'ALL' } } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'bad_emergency' });
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'DECLARE_EMERGENCY', kind: 'FIRE', zone: { kind: 'CIRCLE', x: 50, y: 50, radiusM: 5 } } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'bad_emergency' });
    host.onMessage(desk, { t: 'cmd', id: 3, cmd: { type: 'CLEAR_EMERGENCY' } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'no_emergency' });
    const me = host.engine.getState().workers[0].id;
    const eng = fake(ROLES.ENGINEER, me, me);
    host.addClient(eng);
    host.onMessage(eng, { t: 'cmd', id: 4, cmd: { type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'ALL' } } });
    expect(eng.last('ack')).toMatchObject({ ok: false, error: 'forbidden' });
    host.onMessage(desk, { t: 'cmd', id: 5, cmd: { type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'ALL' }, reason: 'Режим\u0007 «Ковёр»' } });
    expect(desk.last('ack').ok).toBe(true);
    expect(host.engine.getState().emergency.reason).toBe('Режим  «Ковёр»');
    host.onMessage(desk, { t: 'cmd', id: 6, cmd: { type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'ALL' } } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'emergency_active' });
    // Телефон: ЧС видна, отметка — за себя, даже если в команде чужой workerId
    host.publish();
    expect(eng.last('snapshot').emergencies[0]).toMatchObject({ label: 'Воздушная опасность', acked: false });
    const other = host.engine.getState().workers[1].id;
    host.onMessage(eng, { t: 'cmd', id: 7, cmd: { type: 'EMERGENCY_ACK', workerId: other, sheltered: true } });
    expect(eng.last('ack').ok).toBe(true);
    const roll = host.engine.getState().emergency.roll;
    expect(roll.find(r => r.workerId === me).state).toBe('SHELTERED');
    expect(roll.find(r => r.workerId === other).ackSimSec).toBeUndefined();
    host.onMessage(desk, { t: 'cmd', id: 8, cmd: { type: 'CLEAR_EMERGENCY' } });
    expect(desk.last('ack').ok).toBe(true);
    host.onMessage(eng, { t: 'cmd', id: 9, cmd: { type: 'EMERGENCY_ACK', sheltered: true } });
    expect(eng.last('ack')).toMatchObject({ ok: false, error: 'no_emergency' });
  });

  it('отмена вызова: причина чистится и ограничивается, неизвестный вызов отвергается, инженер отменять не может', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const me = host.engine.getState().tasks[0].crew[0].workerId;
    const eng = fake(ROLES.ENGINEER, me, me);
    host.addClient(eng);
    advance(500);
    host.onMessage(eng, { t: 'cmd', id: 2, cmd: { type: 'CANCEL_CALL', taskId: 'T1' } });
    expect(eng.last('ack')).toMatchObject({ ok: false, error: 'forbidden' });
    host.onMessage(desk, { t: 'cmd', id: 3, cmd: { type: 'CANCEL_CALL', taskId: 'нет' } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'unknown_task' });
    host.onMessage(desk, { t: 'cmd', id: 4, cmd: { type: 'CANCEL_CALL', taskId: 'T1', reason: 42 } });
    expect(desk.last('ack')).toMatchObject({ ok: false, error: 'bad_command' });
    host.onMessage(desk, { t: 'cmd', id: 5, cmd: { type: 'CANCEL_CALL', taskId: 'T1', reason: `  ложный\u0007 вызов ${'я'.repeat(300)}` } });
    expect(desk.last('ack').ok).toBe(true);
    const saved = host.engine.getState().allHistoricalTasks.find(t => t.id === 'T1');
    expect(saved.cancelReason.length).toBe(120);
    expect(saved.cancelReason.startsWith('ложный  вызов')).toBe(true);
  });

  it('переопределение решения — только начальник смены', () => {
    const { host } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    const lead = fake(ROLES.SHIFT_LEAD, 'chief');
    host.addClient(desk); host.addClient(lead);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'MANUAL_ASSIGN', taskId: 'x', workerId: 'y' } });
    expect(desk.last('ack')).toMatchObject({ t: 'ack', id: 1, ok: false, error: 'shift_lead_only' });
    host.onMessage(desk, { t: 'cmd', id: 11, cmd: { type: 'CASCADE_DECISION', taskId: 'x', workerId: 'y', approve: true } });
    expect(desk.last('ack')).toMatchObject({ t: 'ack', id: 11, ok: false, error: 'shift_lead_only' });
    host.onMessage(lead, { t: 'cmd', id: 12, cmd: { type: 'CASCADE_DECISION', taskId: 'x', workerId: 'y', approve: 'да' } });
    expect(lead.last('ack')).toMatchObject({ t: 'ack', id: 12, ok: false, error: 'bad_command' });
    // Настройки смены — и диспетчеру, и начальнику
    const cmd = { type: 'CONFIGURE_SHIFT', b1: 5, b2: 3, catA: 2, vehicles: 4 };
    host.onMessage(desk, { t: 'cmd', id: 2, cmd });
    expect(desk.last('ack').ok).toBe(true);
    host.onMessage(lead, { t: 'cmd', id: 3, cmd: { ...cmd, b1: 4 } });
    expect(lead.last('ack').ok).toBe(true);
    expect(host.engine.getState().workers).toHaveLength(9);
  });

  it('вызов на несуществующую стоянку и повтор ID отклоняются, ядро не трогается', () => {
    const { host } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1', { standId: 'НЕТ' }) } });
    expect(desk.last('ack').error).toBe('unknown_stand');
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    host.onMessage(desk, { t: 'cmd', id: 3, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    expect(desk.last('ack').error).toBe('duplicate_task');
    host.onMessage(desk, { t: 'cmd', id: 4, cmd: { type: 'SET_SPEED', speed: 1e9 } });
    expect(desk.last('ack').error).toBe('bad_speed');
  });

  it('журнал: принятые команды с автором и ролью; отклонённые не пишутся', () => {
    const { host, store } = setup();
    const desk = fake(ROLES.DISPATCHER, 'ivanova');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'UNASSIGN', taskId: 'T1', workerId: 'x', reason: 'r' } });
    const cmds = store.listCommands({ limit: 10 });
    expect(cmds.map(c => c.type)).toEqual(['CREATE_CALL']);
    expect(cmds[0]).toMatchObject({ actor: 'ivanova', role: 'DISPATCHER' });
  });

  it('каждое решение назначения сохраняется с аудитом и бригадой', () => {
    const { host, store } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    const [d] = store.listDecisions({ taskId: 'T1' });
    expect(d).toMatchObject({ taskId: 'T1', priority: 'URGENT', auditOk: true });
    expect(d.data.crew.length).toBeGreaterThan(0);
    expect(d.etaMin).toBeGreaterThan(0);
  });

  it('перезапуск сервера: смена поднимается из последнего снимка', () => {
    const store = openStore();
    const first = setup(store);
    const desk = fake(ROLES.DISPATCHER, 'd');
    first.host.addClient(desk);
    first.host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    first.advance(3000);
    first.host.stop();
    const before = first.host.engine.getState();

    const second = setup(store);
    const after = second.host.engine.getState();
    expect(second.host.restoredFrom.simSec).toBeCloseTo(before.simClockSec, 5);
    expect(after.tasks.map(t => [t.id, t.status])).toEqual(before.tasks.map(t => [t.id, t.status]));
    expect(after.workers.map(w => [w.id, w.x, w.y])).toEqual(before.workers.map(w => [w.id, w.x, w.y]));
  });

  it('неотвеченная тревога AOG пишется в журнал и приходит диспетчерским сигналом', () => {
    const { host, store, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T-AOG', { priority: 'AOG' }) } });
    const me = host.engine.getState().tasks[0].crew[0].workerId;
    const eng = fake(ROLES.ENGINEER, me, me);
    host.addClient(eng); // подключённый инженер отвечает сам — автоподтверждения нет
    advance(14000);
    expect(desk.last('alert')).toMatchObject({ kind: 'AOG_NO_REPLY', taskId: 'T-AOG', workerId: me });
    expect(store.listEvents({ limit: 50 }).some(e => e.type === 'aog_no_reply' && e.data.taskId === 'T-AOG')).toBe(true);
  });

  it('публикация только при изменениях и не чаще publishMs', () => {
    const { host, advance } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'SET_PAUSED', paused: true } });
    const n = desk.got.filter(m => m.t === 'state').length;
    advance(2000);
    // на паузе ядро не меняется — состояние не рассылается повторно
    expect(desk.got.filter(m => m.t === 'state').length).toBe(n);
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'SET_PAUSED', paused: false } });
    advance(1000);
    const states = desk.got.filter(m => m.t === 'state').length - n;
    expect(states).toBeGreaterThan(1);
    expect(states).toBeLessThanOrEqual(1 + 1000 / 250 + 1);
  });
});

describe('хранилище', () => {
  it('meta: значение создаётся один раз (PIN инженеров в production)', () => {
    const store = openStore();
    let n = 0;
    const a = store.meta('engineer_pin', () => `pin-${++n}`);
    expect(store.meta('engineer_pin', () => `pin-${++n}`)).toBe(a);
    expect(store.getMeta('engineer_pin')).toBe(a);
    expect(store.secret()).toBe(store.secret());
  });
});

describe('сервер целиком: HTTP и WebSocket', () => {
  let app;
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(8)); });
  afterEach(async () => { vi.restoreAllMocks(); await app?.close(); app = null; resetWeatherOverrides(); });

  const start = async (fetchMetar = async () => 'METAR UUEE 150300Z 05007MPS 2500 -SN BKN010 M03/M05 Q1012', openStand = false) => {
    const store = openStore();
    store.putUser('dispatcher', hashPassword('pw-d'), 'DISPATCHER');
    store.putUser('chief', hashPassword('pw-c'), 'SHIFT_LEAD');
    app = createApp({
      store, engineerPin: '4321', secret: 'test-secret', openStand,
      createEngine: () => {
        const e = new ShiftEngine({ airfieldMode: 'SVO' });
        e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
        return e;
      },
      restoreEngine: s => ShiftEngine.restore(s), publishMs: 50,
      parseMetar: parseMetarWeather, fetchMetar
    });
    const port = await app.listen(0, '127.0.0.1');
    return { base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}/ws`, store };
  };
  const post = (base, path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
  /** Смену создаёт начальник, диспетчер подключается по её коду и PIN */
  const deskLogin = async base => {
    const lead = await (await post(base, '/api/login', { login: 'chief', password: 'pw-c', role: 'SHIFT_LEAD', create: true })).json();
    return post(base, '/api/login', { login: 'dispatcher', password: 'pw-d', role: 'DISPATCHER', room: lead.room, pin: lead.pin });
  };
  const connect = (url, token) => new Promise((resolve, reject) => {
    const s = new WebSocket(url);
    const inbox = [];
    const waiters = [];
    s.on('message', raw => {
      const m = JSON.parse(raw.toString());
      const i = waiters.findIndex(w => w.pred(m));
      if (i >= 0) waiters.splice(i, 1)[0].res(m); else inbox.push(m);
    });
    const api = {
      send: m => s.send(JSON.stringify(m)),
      next: pred => new Promise((res, rej) => {
        const i = inbox.findIndex(pred);
        if (i >= 0) return res(inbox.splice(i, 1)[0]);
        const timer = setTimeout(() => rej(new Error('timeout')), 3000);
        waiters.push({ pred, res: m => { clearTimeout(timer); res(m); } });
      }),
      closed: new Promise(r => s.on('close', code => r(code))),
      close: () => s.close()
    };
    s.on('open', () => { if (token) api.send({ t: 'auth', token }); resolve(api); });
    s.on('error', reject);
  });

  it('сквозной сценарий: вызов от диспетчерской → телефон инженера → «Принял»', async () => {
    const { base, ws } = await start();
    expect((await post(base, '/api/login', { login: 'dispatcher', password: 'xx' })).status).toBe(401);
    const dLogin = await (await (await deskLogin(base))).json();
    const dTok = dLogin.token;
    expect(dLogin.room).toMatch(/^[A-Z0-9]{4}$/);
    const desk = await connect(ws, dTok);
    expect(await desk.next(m => m.t === 'ready')).toMatchObject({ room: dLogin.room });
    await desk.next(m => m.t === 'state');

    desk.send({ t: 'cmd', id: 7, cmd: { type: 'CREATE_CALL', task: call('T-WS') } });
    expect(await desk.next(m => m.t === 'ack' && m.id === 7)).toMatchObject({ ok: true });
    const st = await desk.next(m => m.t === 'state' && m.state.tasks.some(t => t.id === 'T-WS'));
    const me = st.state.tasks.find(t => t.id === 'T-WS').crew[0].workerId;

    // Инженер входит под ID своей смены: K7Q2-B1-07
    const ext = `${dLogin.room}-${me.replace(/^w-/, '').toUpperCase()}`;
    const eTok = (await (await post(base, '/api/login', { login: ext, password: '4321' })).json()).token;
    const eng = await connect(ws, eTok);
    await eng.next(m => m.t === 'ready');
    const view = await eng.next(m => m.t === 'snapshot' && m.notifications.some(n => n.status === 'SENT'));
    const n = view.notifications.find(x => x.status === 'SENT');
    eng.send({ t: 'respond', notificationId: n.id, accept: true });
    await desk.next(m => m.t === 'state' && m.state.notifications.some(x => x.id === n.id && x.status === 'ACCEPTED'));

    const cmds = await (await fetch(base + '/api/commands', { headers: { authorization: `Bearer ${dTok}` } })).json();
    expect(cmds.map(c => c.type)).toEqual(['RESPOND', 'CREATE_CALL']);
    const decisions = await (await fetch(base + '/api/decisions?task=T-WS', { headers: { authorization: `Bearer ${dTok}` } })).json();
    expect(decisions.length).toBe(1);
    desk.close(); eng.close();
  });

  it('журналы закрыты без токена; сокет с чужим токеном закрывается', async () => {
    const { base, ws } = await start();
    for (const p of ['/api/journal', '/api/commands', '/api/decisions']) expect((await fetch(base + p)).status).toBe(401);
    const s = await connect(ws, signToken({ role: 'SHIFT_LEAD', login: 'x' }, 'не-тот-секрет', 60));
    expect(await s.closed).toBe(4003);
  });

  it('частые попытки входа блокируются; работает за префиксом публикации', async () => {
    const { base } = await start();
    const { room, token } = await (await (await deskLogin(base))).json();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await post(base, '/api/login', { login: 'dispatcher', password: 'bad' })).status;
    expect(last).toBe(429);
    // Сведения о смене — только с токеном этой смены
    const h = await (await fetch(base + `/lineops/api/health?room=${room}`, { headers: { authorization: `Bearer ${token}` } })).json();
    expect(h.rooms).toBe(1);
    expect(h.shift.workers).toBe(44);
    // Версия образа: по ней deploy.sh проверяет, что снаружи отвечает выкаченный контейнер
    expect(h.version).toBe(process.env.LINEOPS_VERSION || 'dev');
  });

  it('погода по METAR: только диспетчерская, применяется командой и пишется в журнал', async () => {
    const { base, store } = await start();
    expect((await fetch(base + '/api/weather/metar', { method: 'POST' })).status).toBe(401);
    const tok = (await (await (await deskLogin(base))).json()).token;
    const res = await fetch(base + '/api/weather/metar', { method: 'POST', headers: { authorization: `Bearer ${tok}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: 'BLIZZARD', tempC: -3 });
    expect(app.hub.engine.getState().weatherMode).toBe('BLIZZARD');
    const cmd = store.listCommands({ limit: 5 })[0];
    expect(cmd).toMatchObject({ type: 'SET_WEATHER', actor: 'dispatcher' });
    expect(cmd.payload.source).toBe('METAR UUEE 150300Z');
  });

  it('сводка недоступна — 502, погода не меняется', async () => {
    const { base } = await start(async () => { throw new Error('offline'); });
    const tok = (await (await (await deskLogin(base))).json()).token;
    const res = await fetch(base + '/api/weather/metar', { method: 'POST', headers: { authorization: `Bearer ${tok}` } });
    expect(res.status).toBe(502);
    expect(app.hub.engine.getState().weatherMode).toBe('CLEAR');
  });
  it('открытый стенд: диспетчерская входит без пароля, иначе — нет', async () => {
    const closed = await start();
    expect((await post(closed.base, '/api/login', { login: 'dispatcher', password: '' })).status).toBe(401);
    expect((await (await fetch(closed.base + '/api/health')).json()).openStand).toBe(false);
    await app.close(); app = null;
    const open = await start(undefined, true);
    expect((await (await fetch(open.base + '/api/health')).json()).openStand).toBe(true);
    const res = await post(open.base, '/api/login', { login: 'dispatcher', password: '' });
    expect(res.status).toBe(200);
    const sess = await res.json();
    expect(sess.role).toBe('DISPATCHER');
    // Инженеру PIN всё равно нужен
    const w = (await (await fetch(open.base + `/api/workers?room=${sess.room}`)).json())[0];
    expect((await post(open.base, '/api/login', { login: w.id, password: '', room: sess.room })).status).toBe(401);
  });
  it('смены: у каждой вкладки своя, изолированы, закрытие отключает всех и гасит ID', async () => {
    const { base, ws } = await start(undefined, true);
    const a = await (await post(base, '/api/rooms', {})).json();
    const b = await (await post(base, '/api/rooms', {})).json();
    expect(a.room).not.toBe(b.room);
    expect(app.rooms.list().length).toBe(2);

    // Погода в одной смене не меняет другую
    app.rooms.get(a.room).host.execute({ role: 'DISPATCHER', login: 'dispatcher' }, { type: 'SET_WEATHER', mode: 'BLIZZARD' });
    const speeds = code => { const e = app.rooms.get(code).host.engine; return e.getState().weatherSpeeds.pedestrianKmH; };
    expect(speeds(a.room)).toBeLessThan(speeds(b.room));

    const deskA = await connect(ws, a.token);
    await deskA.next(m => m.t === 'ready');
    expect((await fetch(base + '/api/rooms/close', { method: 'POST', headers: { authorization: `Bearer ${a.token}` } })).status).toBe(200);
    expect(await deskA.next(m => m.t === 'room_closed')).toMatchObject({ reason: 'closed_by_desk' });
    expect(await deskA.closed).toBe(4410);
    expect(app.rooms.get(a.room)).toBeNull();
    // ID закрытой смены больше не работают
    expect((await fetch(base + `/api/workers?room=${a.room}`)).status).toBe(404);
    expect((await post(base, '/api/login', { login: `${a.room}-B1-01`, password: '4321' })).status).toBe(401);
    const again = await connect(ws, a.token);
    expect(await again.closed).toBe(4410);
    // Журнал смены остался для аудита
    expect(app.rooms.store.listEvents({ room: a.room }).map(e => e.type)).toContain('room_closed');
  });

  it('смены: лимит — вытесняется брошенная, а если все заняты — отказ', async () => {
    const store = openStore();
    app = createApp({ store, engineerPin: '1', secret: 's', openStand: true, maxRooms: 2,
      createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const base = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;
    const r1 = await (await post(base, '/api/rooms', {})).json();
    const r2 = await (await post(base, '/api/rooms', {})).json();
    const d1 = await connect(wsUrl, r1.token); await d1.next(m => m.t === 'ready');
    // Третья: вытесняется r2 (без открытой диспетчерской)
    const r3 = await (await post(base, '/api/rooms', {})).json();
    expect(app.rooms.get(r2.room)).toBeNull();
    expect(app.rooms.get(r1.room)).not.toBeNull();
    const d3 = await connect(wsUrl, r3.token); await d3.next(m => m.t === 'ready');
    expect((await post(base, '/api/rooms', {})).status).toBe(503);
  });

  it('сбой в такте изолируется: не выбрасывает ошибку и сохраняет событие', () => {
    const { host } = setup();
    host.engine.advance = () => { throw new Error('sim_crash'); };
    expect(() => host.tick()).not.toThrow();
    const events = host.store.listEvents();
    expect(events.some(e => e.type === 'tick_failed' && e.data?.error?.includes('sim_crash'))).toBe(true);
  });

  it('сбой в ленте feed изолирован и не останавливает публикацию и снимки', () => {
    const { host, advance } = setup();
    host.feed.observe = () => { throw new Error('feed_crash'); };
    let published = false;
    let snapshotted = false;
    host.publish = () => { published = true; };
    host.saveSnapshot = () => { snapshotted = true; };
    advance(15000);
    expect(published).toBe(true);
    expect(snapshotted).toBe(true);
  });

  it('частые ошибки такта троттлятся: журнал не забивается', () => {
    const { host, advance } = setup();
    host.engine.advance = () => { throw new Error('repeated_crash'); };
    advance(60000);
    const events = host.store.listEvents().filter(e => e.type === 'tick_failed');
    expect(events.length).toBeLessThanOrEqual(2);
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  it('после сбоя движка снимок не пишется и лента не читает состояние', () => {
    const { host, advance } = setup();
    let snapshots = 0, observed = 0;
    host.saveSnapshot = () => { snapshots++; };
    host.feed.observe = () => { observed++; };
    host.engine.advance = () => { throw new Error('sim_crash'); };
    advance(15000);
    expect(snapshots).toBe(0);
    expect(observed).toBe(0);
  });

  it('сбой публикации не мешает снимкам', () => {
    const { host, advance } = setup();
    let snapshots = 0;
    host.saveSnapshot = () => { snapshots++; };
    host.publish = () => { throw new Error('publish_crash'); };
    host.engine.touch?.();
    host.skippedPublish = true;
    advance(15000);
    expect(snapshots).toBeGreaterThan(0);
    expect(host.store.listEvents().some(e => e.type === 'tick_failed' && e.data?.scope === 'publish')).toBe(true);
  });

  it('о двух разных сбоях сообщается про каждый', () => {
    const { host, advance } = setup();
    const desk = { role: 'DISPATCHER', login: 'd', sent: [], send(m) { this.sent.push(m); } };
    host.addClient(desk);
    host.feed.observe = () => { throw new Error('feed_crash'); };
    host.saveSnapshot = () => { throw new Error('disk_full'); };
    advance(10000);
    const scopes = host.store.listEvents().filter(e => e.type === 'tick_failed').map(e => e.data?.scope);
    expect(new Set(scopes)).toEqual(new Set(['feed', 'snapshot']));
    expect(desk.sent.filter(m => m.t === 'toast' && /Сбой/.test(m.message)).length).toBe(2);
  });

  it('смены переживают перезапуск сервера', async () => {
    const store = openStore();
    const mk = () => createApp({ store, engineerPin: '1', secret: 's', openStand: true,
      createEngine: () => new ShiftEngine({ airfieldMode: 'SVO' }), restoreEngine: s => ShiftEngine.restore(s) });
    app = mk();
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const r = await (await post(`http://127.0.0.1:${port}`, '/api/rooms', {})).json();
    app.rooms.get(r.room).host.execute({ role: 'DISPATCHER', login: 'd' }, { type: 'CREATE_CALL', task: call('T-KEEP') });
    await app.close();
    app = mk();
    expect(app.rooms.get(r.room).host.engine.getState().tasks.some(t => t.id === 'T-KEEP')).toBe(true);
  });

  it('принимает SET_SHIFT_OPERATOR от диспетчерской и обновляет операторов смены', async () => {
    const store = openStore();
    app = createApp({ store, engineerPin: '1', secret: 's', openStand: true,
      createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const r = await (await post(`http://127.0.0.1:${port}`, '/api/rooms', {})).json();
    const host = app.rooms.get(r.room).host;
    const err = host.execute({ role: 'DISPATCHER', login: 'dispatcher' }, {
      type: 'SET_SHIFT_OPERATOR',
      profile: {
        fullName: 'Иванов Алексей Петрович',
        shortName: 'Иванов А.П.',
        tabNo: '0001',
        role: 'DISPATCHER'
      }
    });
    expect(err).toBeNull();
    expect(host.engine.getState().shiftOperators?.dispatcher?.shortName).toBe('Иванов А.П.');
  });

  it('вход второго устройства под тем же workerId не вытесняет первую сессию: устройства работают параллельно', () => {
    const { host } = setup();
    const me = host.engine.getState().workers[0].id;
    const dev1 = fake(ROLES.ENGINEER, me, me, 'dev-alpha');
    const dev2 = fake(ROLES.ENGINEER, me, me, 'dev-beta');
    host.addClient(dev1);
    expect([...host.clients]).toContain(dev1);

    host.addClient(dev2);
    expect([...host.clients]).toContain(dev1);
    expect([...host.clients]).toContain(dev2);
    expect(dev1.last('session_preempted')).toBeUndefined();
  });

  it('реконнект того же устройства (deviceId) тихо замещает старый сокет без session_preempted', () => {
    const { host } = setup();
    const me = host.engine.getState().workers[0].id;
    const socketOld = fake(ROLES.ENGINEER, me, me, 'dev-alpha');
    const socketNew = fake(ROLES.ENGINEER, me, me, 'dev-alpha');
    host.addClient(socketOld);
    host.addClient(socketNew);
    expect([...host.clients]).not.toContain(socketOld);
    expect([...host.clients]).toContain(socketNew);
    expect(socketOld.last('session_preempted')).toBeUndefined();
  });
});
