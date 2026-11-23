import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RoomManager } from './rooms.mjs';
import { openStore } from './store.mjs';
import { LineOpsBot } from './bot.mjs';
import { ShiftEngine, SCENARIO_NAMES } from '../src/engine/ShiftEngine';
import { buildSvoScene, buildCustomScene } from '../src/services/mapScene';
import { renderRouteSvg } from '../src/services/routeImage';
import { buildCallTask, isAogDefect } from '../src/services/callFactory';
import { DEFECT_TYPES } from '../src/constants';
import { FAULT_SYSTEMS, FAULT_CATALOG, getFaultById, getFaultsBySystem } from '../src/constants/faultCatalog';
import { WEATHER_PROFILES, WEATHER_ORDER } from '../src/core/weather';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { SVO_STAND_GROUPS } from '../src/constants';
const S1 = SVO_STAND_GROUPS.B[0];
const S1_LABEL = S1.replace('STAND_', '');

const mulberry = (seed) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Поддельный Telegram: запоминает вызовы, выдаёт номера сообщений */
const fakeApi = () => {
  const calls = [];
  let mid = 100;
  return {
    calls,
    of: method => calls.filter(c => c.method === method),
    texts: chatId => calls.filter(c => c.params.chat_id === chatId && (c.method === 'sendMessage' || c.method === 'sendPhoto')).map(c => c.params.text ?? c.params.caption),
    async call(method, params = {}, files) {
      calls.push({ method, params, files });
      if (method === 'sendPhoto') return { message_id: ++mid, photo: [{ file_id: `photo-${mid}` }] };
      if (method === 'sendMessage' || method === 'sendSticker') return { message_id: ++mid };
      return true;
    }
  };
};

const lib = {
  renderRouteSvg, buildSvoScene, buildCustomScene, buildCallTask, isAogDefect, DEFECT_TYPES, SCENARIO_NAMES,
  FAULT_SYSTEMS, FAULT_CATALOG, getFaultById, getFaultsBySystem, WEATHER_PROFILES, WEATHER_ORDER
};

const setup = ({ openStand = true } = {}) => {
  let clock = 1_760_000_000_000;
  const store = openStore();
  const rooms = new RoomManager({
    store,
    createEngine: () => {
      const e = new ShiftEngine({ airfieldMode: 'SVO', now: () => clock, rand: mulberry(7), simSpeed: 1 });
      e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
      return e;
    },
    restoreEngine: snap => {
      const e = ShiftEngine.restore(snap, { airfieldMode: 'SVO', now: () => clock, rand: mulberry(7) });
      e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
      return e;
    },
    now: () => clock,
    publishMs: 100
  });
  const room = rooms.create();
  const host = room.host;
  const api = fakeApi();
  const png = vi.fn(() => new Uint8Array([137, 80, 78, 71]));
  const bot = new LineOpsBot({ rooms, store, api, lib, renderPng: png, stickers: { get: k => `st-${k}` }, openStand, auth: { engineerPin: 'pin-1234', checkLead: pw => pw === 'chief-pass' }, now: () => clock, log: () => {} });
  const advance = async ms => {
    for (let t = 0; t < ms; t += 100) { clock += 100; for (const r of rooms.list()) r.host.tick(); vi.advanceTimersByTime(100); }
    await bot.flush();
  };
  const desk = { role: 'DISPATCHER', login: 'dispatcher' };
  let inId = 9000;
  const msg = (chatId, text, from = { id: chatId, first_name: 'Тест' }) => bot.handleUpdate({ message: { message_id: ++inId, chat: { id: chatId, type: 'private' }, from, text } }).then(() => bot.flush());
  const press = (chatId, data, messageId = 1, text) => bot.handleUpdate({ callback_query: { id: 'cq', data, message: { chat: { id: chatId }, message_id: messageId, text } } }).then(() => bot.flush());
  /** Ссылка из QR карточки: K7Q2_B1-07 */
  const qr = (workerId, code = room.code) => `/start ${code}_${workerId.replace(/^w-/, '').toUpperCase()}`;
  /** Сдвинуть часы без тиков смены — для окон вне симуляции */
  const skip = ms => { clock += ms; };
  return { host, room, rooms, store, api, bot, png, advance, skip, desk, msg, press, qr, now: () => clock };
};

/** Вызов, который ядро отдаст одному сотруднику (B2, авионика) */
const call = (id, standId = S1, defectId = 'ATA34') => {
  const stand = new ShiftEngine({ airfieldMode: 'SVO' }).getStands().find(s => s.id === standId);
  return buildCallTask({ id, stand, defectId, needPart: false });
};

beforeEach(() => { vi.useFakeTimers(); resetWeatherOverrides(); });
afterEach(() => { vi.useRealTimers(); });

describe('бот: вход', () => {
  it('по ID из QR-ссылки — привязывает чат и подключает сотрудника к смене', async () => {
    const { host, store, api, msg, qr } = setup();
    const w = host.engine.getState().workers[3];
    await msg(11, qr(w.id));
    expect(store.tgLinks()).toEqual([expect.objectContaining({ chatId: 11, kind: 'WORKER', workerId: w.id })]);
    expect(host.engineerIds()).toContain(w.id);
    expect(store.tgLinks()[0].room).toMatch(/^[A-Z0-9]{4}$/);
    // Сам отвечает на вызовы: автоподтверждение для него выключено
    expect(host.engine.getState().manualAckWorkerIds).toContain(w.id);
    expect(api.texts(11).join('\n')).toContain(w.name);
    expect(api.texts(11).join('\n')).toContain(`-${w.id.slice(2).toUpperCase()}`);
    expect(api.of('sendSticker').some(c => c.params.sticker === 'st-hello')).toBe(true);
  });

  it('по фамилии; неизвестный — понятный отказ', async () => {
    const { host, store, api, msg, qr } = setup();
    const workers = host.engine.getState().workers;
    const w = workers.find(x => workers.filter(y => y.name.split(' ')[0] === x.name.split(' ')[0]).length === 1);
    await msg(12, w.name.split(' ')[0]);
    expect(store.tgLinks()[0]?.workerId).toBe(w.id);
    await msg(13, 'Несуществующий');
    expect(api.texts(13).at(-1)).toContain('Не нашёл');
  });

  it('тот же сотрудник с другого телефона — старый чат отвязывается', async () => {
    const { host, store, msg, qr } = setup();
    const w = host.engine.getState().workers[0];
    await msg(21, qr(w.id));
    await msg(22, qr(w.id));
    expect(store.tgLinks().map(l => l.chatId)).toEqual([22]);
  });

  it('после перезапуска привязки восстанавливаются', async () => {
    const { host, store, api, msg, qr, rooms } = setup();
    const w = host.engine.getState().workers[1];
    await msg(31, qr(w.id));
    const bot2 = new LineOpsBot({ rooms, store, api, lib, now: Date.now, log: () => {} });
    bot2.restore();
    expect(bot2.chats.get(31)?.workerId).toBe(w.id);
  });

  it('вне тестового стенда: /lead спрашивает код даже при одной смене, по фамилии не входит', async () => {
    const { host, room, store, api, msg, press } = setup({ openStand: false });
    await msg(15, '/lead');
    expect(store.tgLinks()).toHaveLength(0);
    expect(api.texts(15).at(-1)).toMatch(/код смены/);
    await msg(15, room.code);
    // Одного кода мало: бот просит пароль начальника смены
    expect(store.tgLinks()).toHaveLength(0);
    expect(api.texts(15).at(-1)).toMatch(/пароль/);
    await msg(15, 'chief-pass');
    expect(store.tgLinks()[0]).toMatchObject({ chatId: 15, kind: 'LEAD', room: room.code });

    const w = host.engine.getState().workers[0];
    await msg(16, w.name.split(' ')[0]);
    expect(store.tgLinks().some(l => l.chatId === 16)).toBe(false);
    expect(api.texts(16).at(-1)).toContain('Не нашёл');
    // Кнопка выбора себя из списка тоже не входит
    await press(16, `me:${room.code}:${w.id}`);
    expect(store.tgLinks().some(l => l.chatId === 16)).toBe(false);
  });

  it('перебор кодов: после 5 промахов вход закрыт на 10 минут, даже с верным кодом', async () => {
    const { room, store, api, msg, skip } = setup({ openStand: false });
    const wrong = room.code === 'ZZZ0' ? 'ZZZ1' : 'ZZZ0';
    for (let i = 0; i < 5; i++) await msg(17, `${wrong}_LEAD`);
    await msg(17, `${room.code}_LEAD`);
    expect(store.tgLinks()).toHaveLength(0);
    expect(api.texts(17).at(-1)).toMatch(/Слишком много неверных попыток/);
    skip(10 * 60_000);
    await msg(17, `${room.code}_LEAD`);
    await msg(17, 'chief-pass');
    expect(store.tgLinks()[0]).toMatchObject({ chatId: 17, kind: 'LEAD' });
  });

  it('вне стенда инженер входит по ID и PIN; неверный PIN считается промахом, сообщение с PIN удаляется', async () => {
    const { host, store, api, msg, qr } = setup({ openStand: false });
    const w = host.engine.getState().workers[0];
    await msg(18, qr(w.id));
    expect(store.tgLinks()).toHaveLength(0);
    expect(api.texts(18).at(-1)).toMatch(/PIN/);
    await msg(18, 'не-тот-pin');
    expect(store.tgLinks()).toHaveLength(0);
    expect(api.texts(18).at(-1)).toMatch(/Неверный/);
    await msg(18, 'pin-1234');
    expect(store.tgLinks()[0]).toMatchObject({ chatId: 18, kind: 'WORKER', workerId: w.id });
    // обе попытки с PIN удалены из чата
    expect(api.of('deleteMessage').filter(c => c.params.chat_id === 18).length).toBeGreaterThanOrEqual(2);
    // события входа в журнале: промах записан
    expect(host.store.listEvents({ limit: 50, room: host.room }).some(e => e.type === 'tg_login_failed')).toBe(true);
  });

  it('без настроенных паролей вход вне стенда закрыт полностью', async () => {
    const { host, rooms, store, api, msg, qr } = setup({ openStand: false });
    const closed = new LineOpsBot({ rooms, store, api, lib, openStand: false, auth: null, now: Date.now, log: () => {} });
    const w = host.engine.getState().workers[0];
    await closed.handleUpdate({ message: { message_id: 1, chat: { id: 19, type: 'private' }, from: { id: 19, first_name: 'Т' }, text: qr(w.id) } });
    await closed.flush();
    expect(store.tgLinks()).toHaveLength(0);
    expect(api.texts(19).at(-1)).toMatch(/закрыт/);
  });
});

describe('бот: вызов инженеру', () => {
  it('картинка маршрута с кнопками, «Принял» уходит в ядро, по окончании — «Готово»', async () => {
    const { host, api, png, advance, desk, msg, press, qr } = setup();
    host.execute(desk, { type: 'CREATE_CALL', task: call('T-1') });
    await advance(200);
    const n = host.engine.getState().notifications.find(x => x.taskId === 'T-1');
    expect(n?.status).toBe('SENT');
    await msg(41, qr(n.workerId));
    await advance(200);

    const photo = api.of('sendPhoto').find(c => c.params.chat_id === 41);
    expect(photo).toBeTruthy();
    expect(photo.files.photo.type).toBe('image/png');
    expect(png).toHaveBeenCalledTimes(1);
    expect(photo.params.caption).toContain(S1_LABEL);
    expect(JSON.stringify(photo.params.reply_markup)).toContain(`a:${n.id}`);

    await press(41, `a:${n.id}`);
    expect(host.engine.getState().notifications.find(x => x.id === n.id).status).toBe('ACCEPTED');
    await advance(1000);
    expect(api.of('sendSticker').some(c => c.params.chat_id === 41 && c.params.sticker === 'st-go')).toBe(true);

    // Путь к борту: сообщение «на месте»
    for (let i = 0; i < 20 && !api.texts(41).some(t => /Вы у борта/.test(t || '')); i++) await advance(30_000);
    expect(api.texts(41).join('\n')).toMatch(/Вы у борта/);

    // Доклад инженера об окончании работ и одобрение закрытия (CRS)
    await press(41, 'fw:T-1');
    host.execute(desk, { type: 'APPROVE_COMPLETION', taskId: 'T-1' });
    await advance(1000);
    const all = api.texts(41).join('\n');
    expect(all).toMatch(/завершены/);
    // Картинка рисовалась один раз
    expect(png).toHaveBeenCalledTimes(1);
  });

  it('«Не могу» — отказ передаётся, карточка закрывается', async () => {
    const { host, api, advance, desk, msg, press, qr } = setup();
    host.execute(desk, { type: 'CREATE_CALL', task: call('T-2') });
    await advance(200);
    const n = host.engine.getState().notifications.find(x => x.taskId === 'T-2');
    await msg(51, qr(n.workerId));
    await advance(200);
    await press(51, `d:${n.id}`);
    await advance(500);
    expect(host.engine.getState().notifications.find(x => x.id === n.id).status).toBe('DECLINED');
    const edits = api.of('editMessageCaption').filter(c => c.params.chat_id === 51);
    expect(edits.at(-1)?.params.caption).toMatch(/Вызов отказ/);
  });

  it('AOG — тревога повторяется, пока нет ответа', async () => {
    const { host, api, advance, desk, msg, qr } = setup();
    host.execute(desk, { type: 'CREATE_CALL', task: { ...call('T-3'), priority: 'AOG' } });
    await advance(200);
    const n = host.engine.getState().notifications.find(x => x.taskId === 'T-3' && x.status === 'SENT');
    await msg(61, qr(n.workerId));
    await advance(200);
    expect(api.of('sendSticker').some(c => c.params.chat_id === 61 && c.params.sticker === 'st-aog')).toBe(true);
    await advance(10_500);
    expect(api.texts(61).some(t => /ТРЕВОГА AOG/.test(t || ''))).toBe(true);
  });
});

describe('бот: ЧС', () => {
  it('в зоне — тревога с маршрутом до укрытия и повторами до ответа, «Я в укрытии» — в перекличку; вне зоны — предупреждение; отбой', async () => {
    const { host, api, advance, desk, msg, press, qr } = setup();
    const ws = host.engine.getState().workers.filter(w => !w.offShift);
    const south = ws.find(w => w.y > 60);
    const north = ws.find(w => w.y < 40);
    await msg(81, qr(north.id));
    await msg(82, qr(south.id));
    await advance(200);
    host.execute(desk, { type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'NORTH' }, reason: 'Режим «Ковёр»' });
    await advance(300);
    const mine = api.texts(81).join('\n');
    expect(mine).toMatch(/ЧС: Воздушная опасность/);
    expect(mine).toMatch(/укрытие/);
    // Кнопки отметки — в тревоге (картинкой с маршрутом, а если он уже у укрытия — текстом)
    expect(api.calls.some(c => c.params.chat_id === 81 && /ЧС/.test(c.params.caption ?? c.params.text ?? '') && JSON.stringify(c.params.reply_markup ?? '').includes('es:'))).toBe(true);
    expect(api.texts(82).join('\n')).toMatch(/Вы вне зоны/);
    // Без ответа — повтор
    const before = api.texts(81).length;
    await advance(10_500);
    expect(api.texts(81).length).toBeGreaterThan(before);
    const id = host.engine.getState().emergency.id;
    await press(81, `es:${id}`);
    expect(host.engine.getState().emergency.roll.find(r => r.workerId === north.id).state).toBe('SHELTERED');
    const after = api.texts(81).length;
    await advance(21_000);
    expect(api.texts(81).length).toBe(after);
    host.execute(desk, { type: 'CLEAR_EMERGENCY' });
    await advance(300);
    expect(api.texts(81).join('\n')).toMatch(/Отбой ЧС/);
    expect(api.texts(82).join('\n')).toMatch(/Отбой ЧС/);
  });
});

describe('бот: решение MCC', () => {
  it('начальнику — «нужно решение MCC» с предложением и кнопками, «Отложить по MEL» — дефект отложен', async () => {
    const { host, api, advance, msg, press, desk } = setup();
    await msg(95, '/start lead');
    await advance(200);
    const t = call('MCC-1');
    host.execute(desk, { type: 'CREATE_CALL', task: { ...t, mel: 'C' } });
    await advance(300);
    const e = host.engine;
    e.tasks = e.tasks.map(x => (x.id === 'MCC-1' ? { ...x, status: 'WORKING', mcc: { phase: 'PENDING', inspectSec: 8, waitSec: 0, finding: 'CONFIRMED', findingBy: 'auto', proposal: { decision: 'DEFER', reason: 'Деталь через 60 мин' } } } : x));
    await advance(1500);
    const notice = api.of('sendMessage').find(c => c.params.chat_id === 95 && /Нужно решение MCC/.test(c.params.text));
    expect(notice).toBeTruthy();
    expect(notice.params.text).toMatch(/кат\. C/);
    expect(JSON.stringify(notice.params.reply_markup)).toContain('mc:DEFER:MCC-1');
    await press(95, 'mc:DEFER:MCC-1', 600);
    const st = host.engine.getState();
    expect(st.deferredDefects).toHaveLength(1);
    expect(st.deferredDefects[0]).toMatchObject({ taskId: 'MCC-1', mel: 'C' });
    // Повторное нажатие — уже решено
    await press(95, 'mc:RECTIFY:MCC-1', 600);
    expect(api.of('answerCallbackQuery').at(-1).params.text).toMatch(/уже|закрыт/);
  });

  it('инженеру — «Осмотр закончен, что нашли?»; «не подтвердился» — вызов закрыт, «вы свободны»', async () => {
    const { host, api, advance, msg, press, desk, qr } = setup();
    host.execute(desk, { type: 'CREATE_CALL', task: call('MCC-2') });
    await advance(300);
    const t = host.engine.getState().tasks.find(x => x.id === 'MCC-2');
    const workerId = t.crew[0].workerId;
    await msg(96, qr(workerId));
    await advance(500);
    const n = host.engine.getState().notifications.find(x => x.taskId === 'MCC-2' && x.workerId === workerId);
    if (n.status === 'SENT') await press(96, `a:${n.id}`);
    await advance(300);
    const e = host.engine;
    e.tasks = e.tasks.map(x => (x.id === 'MCC-2' ? { ...x, status: 'WORKING', mcc: { phase: 'FINDING', inspectSec: 8, waitSec: 0 } } : x));
    await advance(1000);
    const ask = api.of('sendMessage').find(c => c.params.chat_id === 96 && /Осмотр закончен/.test(c.params.text));
    expect(ask).toBeTruthy();
    expect(JSON.stringify(ask.params.reply_markup)).toContain('fi:NOT_CONFIRMED:MCC-2');
    await press(96, 'fi:NOT_CONFIRMED:MCC-2', 700);
    await advance(1000);
    const closed = host.engine.getState().allHistoricalTasks.find(x => x.id === 'MCC-2');
    expect(closed).toMatchObject({ status: 'COMPLETED', closure: 'NO_FAULT' });
    expect(api.texts(96).join('\n')).toMatch(/Дефект не подтвердился|дефект не подтвердился/);
  });
});

describe('бот: ЧС у начальника смены', () => {
  it('кнопка «🚨 ЧС»: объявить в один нажим, сообщения о ЧС и все в укрытии, перекличка, отбой с итогом', async () => {
    const { host, api, advance, msg, press } = setup();
    await msg(91, '/start lead');
    await advance(200);
    await msg(91, '🚨 ЧС');
    expect(JSON.stringify(api.of('sendMessage').at(-1).params.reply_markup)).toContain('em:AIR:ALL');
    await press(91, 'em:AIR:ALL', 500);
    expect(host.engine.getState().emergency?.kind).toBe('AIR');
    await advance(1500);
    expect(api.texts(91).some(t => /ЧС: Воздушная опасность/.test(t || ''))).toBe(true);
    await msg(91, '📊 Сводка');
    expect(api.texts(91).at(-1)).toMatch(/ЧС: Воздушная опасность/);
    await msg(91, '🚨 ЧС');
    expect(api.texts(91).at(-1)).toMatch(/В укрытии/);
    for (let i = 0; i < 40 && host.engine.getState().emergency?.allShelteredSimSec == null; i++) await advance(10_000);
    await advance(1500);
    if (host.engine.getState().emergency?.allShelteredSimSec != null) expect(api.texts(91).some(t => /Все в укрытии/.test(t || ''))).toBe(true);
    await press(91, 'em:off', 600);
    expect(host.engine.getState().emergency).toBeNull();
    await advance(1500);
    expect(api.texts(91).some(t => /Отбой ЧС/.test(t || ''))).toBe(true);
  }, 60_000);
});

describe('бот: начальник смены', () => {
  it('сводка, AOG и тревога приходят сами', async () => {
    const { host, api, advance, desk, msg, qr } = setup();
    await msg(71, '/start lead');
    expect(api.texts(71).join('\n')).toMatch(/начальник смены/);
    expect(api.texts(71).join('\n')).toMatch(/Смена ·/);
    await advance(1500);
    host.execute(desk, { type: 'CREATE_CALL', task: { ...call('T-4'), priority: 'AOG' } });
    await advance(1500);
    expect(api.texts(71).some(t => /Новый AOG/.test(t || ''))).toBe(true);
  });

  it('старый путь без каталога: стоянка → неисправность из DEFECT_TYPES', async () => {
    const { host, api, advance, msg, press } = setup();
    await msg(81, '/start lead');
    await msg(81, '➕ Новый вызов');
    expect(JSON.stringify(api.of('sendMessage').at(-1).params.reply_markup)).toContain(`ns:${S1}`);
    await press(81, `ns:${S1}`, 500);
    await press(81, `nd:${S1}|ATA32`, 500);
    const t = host.engine.getState().tasks.find(x => x.standId === S1);
    expect(t?.defectLabel).toBe('Шасси и тормоза');
    // Команда в журнале — от имени чата начальника
    expect(host.store.listCommands().find(c => c.type === 'CREATE_CALL')?.actor).toBe('tg:81');
    await advance(2500);
    expect(api.texts(81).some(x => /назначены/.test(x || ''))).toBe(true);
  });

  it('предупреждение о риске срыва норматива (SLA pre-warning) приходит до истечения 15 минут', async () => {
    const { host, api, advance, desk, msg } = setup();
    await msg(72, '/start lead');
    await advance(1500);
    host.execute(desk, { type: 'CREATE_CALL', task: call('T-RISK') });
    await advance(500);
    const t = host.engine.getState().tasks.find(x => x.id === 'T-RISK');
    expect(t).toBeTruthy();
    // Прошло 10 минут, норматив 15 мин, а до прибытия ещё 8 мин -> lateMin = 3 > 0
    t.createdAtSimSec = host.engine.getState().simClockSec - 10 * 60;
    t.slaLimitMinutes = 15;
    t.maxEtaMinutes = 8;
    t.status = 'DISPATCHED';
    t.crew = [{ workerId: 'w-1', workerName: 'Иванов И.', etaMinutes: 8 }];
    await advance(1500);
    expect(api.texts(72).some(txt => /Риск срыва норматива/.test(txt || ''))).toBe(true);
  });

  it('карточка вызова: перевод в AOG и отмена', async () => {
    const { host, advance, desk, msg, press } = setup();
    await msg(91, '/start lead');
    host.execute(desk, { type: 'CREATE_CALL', task: call('T-5') });
    await advance(300);
    await press(91, 't:T-5');
    await press(91, 'ta:T-5');
    expect(host.engine.getState().tasks.find(x => x.id === 'T-5').priority).toBe('AOG');
    await press(91, 'tx!:T-5');
    expect(host.engine.getState().tasks.find(x => x.id === 'T-5' && x.status !== 'COMPLETED')).toBeFalsy();
  });

  it('инженер не может выполнять команды начальника', async () => {
    const { host, msg, press, qr } = setup();
    const w = host.engine.getState().workers[0];
    await msg(95, qr(w.id));
    await press(95, `nd:${S1}|ATA32`);
    expect(host.engine.getState().tasks.length).toBe(0);
  });

  it('каталог неисправностей: выбор системы, пагинация по 5 штук и создание вызова', async () => {
    const { host, api, msg, press } = setup();
    await msg(82, '/start lead');
    await msg(82, '➕ Новый вызов');
    // Шаг 1: выбор стоянки
    expect(JSON.stringify(api.of('sendMessage').at(-1).params.reply_markup)).toContain(`ns:${S1}`);
    await press(82, `ns:${S1}`, 500);

    // Шаг 2: список систем FAULT_SYSTEMS
    const sysMsg = api.calls.filter(c => c.method === 'editMessageText').at(-1);
    expect(sysMsg.params.text).toContain('Шаг 2 из 3 — система ВС:');
    expect(JSON.stringify(sysMsg.params.reply_markup)).toContain(`nsys:${S1}:GEAR:0`);

    // Шаг 3: открываем систему GEAR, страница 0
    await press(82, `nsys:${S1}:GEAR:0`, 500);
    const page0Msg = api.calls.filter(c => c.method === 'editMessageText').at(-1);
    expect(page0Msg.params.text).toContain('стр. 1 из');
    const page0Buttons = page0Msg.params.reply_markup.inline_keyboard.filter(row => row.some(b => b.callback_data?.startsWith('nflt:')));
    // Ровно 5 штук на странице!
    expect(page0Buttons.length).toBe(5);
    // Проверяем наличие кнопки "Вперёд" ▶️
    expect(JSON.stringify(page0Msg.params.reply_markup)).toContain(`nsys:${S1}:GEAR:1`);

    // Переходим на страницу 1
    await press(82, `nsys:${S1}:GEAR:1`, 500);
    const page1Msg = api.calls.filter(c => c.method === 'editMessageText').at(-1);
    expect(page1Msg.params.text).toContain('стр. 2 из');
    // На второй странице есть кнопка "Назад" ◀️
    expect(JSON.stringify(page1Msg.params.reply_markup)).toContain(`nsys:${S1}:GEAR:0`);

    // Выбираем неисправность
    const fault = getFaultsBySystem('GEAR')[0];
    await press(82, `nflt:${S1}:${fault.id}`, 500);
    const t = host.engine.getState().tasks.find(x => x.standId === S1);
    expect(t?.faultId).toBe(fault.id);
    expect(t?.defectLabel).toBe(fault.name);
    // AOG справочник не включает: «часто AOG» создаётся срочным
    expect(t?.priority).toBe(fault.priority === 'AOG' ? 'URGENT' : fault.priority);
  });

  it('управление погодой: кнопка 🌤 Погода, выбор режима и отражение в сводке', async () => {
    const { host, api, msg, press } = setup();
    await msg(83, '/start lead');
    await msg(83, '🌤 Погода');
    const wxMsg = api.calls.filter(c => c.method === 'sendMessage').at(-1);
    expect(wxMsg.params.text).toContain('Погода на перроне');
    expect(JSON.stringify(wxMsg.params.reply_markup)).toContain('wth:CLEAR');
    expect(JSON.stringify(wxMsg.params.reply_markup)).toContain('wth:BLIZZARD');

    // Переключаем погоду на BLIZZARD
    await press(83, 'wth:BLIZZARD', 600);
    expect(host.engine.getState().weatherMode).toBe('BLIZZARD');

    // Проверяем сводку
    await msg(83, '📊 Сводка');
    expect(api.texts(83).at(-1)).toMatch(/метель/);
  });

  it('логистика ЗИП: оповещение инженера о доставке шаттлом, кнопка получения и TUI-график у начальника', async () => {
    const { host, api, advance, desk, msg, press, qr } = setup();
    const stand = new ShiftEngine({ airfieldMode: 'SVO' }).getStands().find(s => s.id === S1);
    const task = {
      ...buildCallTask({ id: 'T-ZIP', stand, defectId: 'ATA34', needPart: true, partName: 'Блок ADIRU' }),
      partPlan: {
        mode: 'COURIER',
        partName: 'Блок ADIRU',
        courierLabel: 'Шаттл ЗИП-1',
        partEtaMin: 2,
        crewEtaMin: 4,
        readyEtaMin: 4,
        alternativeEtaMin: null,
        delivered: false,
        explanation: 'Шаттл параллельно',
        plannedAtSimSec: 10
      }
    };
    host.execute(desk, { type: 'CREATE_CALL', task });
    await advance(300);

    // Начальник открывает карточку вызова — там TUI график
    await msg(85, '/start lead');
    await press(85, 't:T-ZIP');
    const leadCard = api.texts(85).find(t => t?.includes('График прибытия'));
    expect(leadCard).toBeTruthy();
    expect(leadCard).toContain('<pre>');
    expect(leadCard).toContain('Шаттл');
    // Инженер ещё не ответил — полоса пустая, без выдуманного движения
    expect(leadCard).toMatch(/\[░{10}\] ждёт ответа/);

    // Инженер, которому назначен вызов, входит в бот и принимает вызов
    const notif = host.engine.getState().notifications.find(n => n.taskId === 'T-ZIP');
    await msg(84, qr(notif.workerId));
    await press(84, `a:${notif.id}`);
    await advance(200);

    // Шаттл доставил деталь (имитация в ядре)
    const curTask = host.engine.getState().tasks.find(x => x.id === 'T-ZIP');
    curTask.partPlan = {
      mode: 'COURIER',
      partName: 'Блок ADIRU',
      courierLabel: 'Шаттл ЗИП-1',
      partEtaMin: 2,
      crewEtaMin: 4,
      readyEtaMin: 4,
      alternativeEtaMin: null,
      delivered: true,
      explanation: 'Шаттл параллельно',
      plannedAtSimSec: 10
    };
    await advance(300);

    // Инженеру пришел пуш с кнопкой получения детали
    expect(api.texts(84).some(t => t?.includes('Шаттл доставил деталь к борту!'))).toBe(true);

    // Инженер подтверждает получение детали
    await press(84, 'pr:T-ZIP', 700);
    const lastCqAnswer = api.calls.find(c => c.method === 'answerCallbackQuery' && c.params?.text?.includes('Получение детали подтверждено'));
    expect(lastCqAnswer).toBeTruthy();
  });
});

describe('бот: смены и «аннигиляция»', () => {
  it('закрытие смены: итог каждому, кнопки убраны, привязки стёрты, ID больше не работает', async () => {
    const { host, room, rooms, store, api, bot, msg, qr } = setup();
    const w = host.engine.getState().workers[2];
    await msg(101, qr(w.id));
    await msg(102, '/start lead');
    expect(store.tgLinks()).toHaveLength(2);

    rooms.close(room.code, 'closed_by_desk');
    await bot.flush();
    expect(store.tgLinks()).toHaveLength(0);
    const last = id => api.of('sendMessage').filter(c => c.params.chat_id === id).at(-1).params;
    expect(last(101).text).toMatch(new RegExp(`Смена ${room.code} закрыта`));
    expect(last(101).text).toMatch(/Ваш итог/);
    expect(last(101).reply_markup).toEqual({ remove_keyboard: true });
    expect(last(102).text).toMatch(/Итог смены/);
    // Чат очищен: удалены все сообщения сессии — бота и человека, кроме итога
    const deleted = api.of('deleteMessages').filter(c => c.params.chat_id === 101).flatMap(c => c.params.message_ids);
    const sentBefore = api.calls.filter(c => c.params.chat_id === 101 && /^send/.test(c.method) && c.params.text !== last(101).text).length;
    expect(deleted.length).toBeGreaterThanOrEqual(sentBefore);
    expect(deleted).toContain(9001);
    expect(store.tgTrail(101)).toEqual([]);
    expect(host.clients.size).toBe(0);

    // Старый QR — понятный отказ, а не вход
    await msg(101, qr(w.id));
    expect(last(101).text).toMatch(/закрыта или не найдена/);
    expect(store.tgLinks()).toHaveLength(0);
  });

  it('у каждой смены свои люди: тот же ID в другой смене — другой вход', async () => {
    const { host, room, rooms, store, msg, qr } = setup();
    const other = rooms.create();
    const w = host.engine.getState().workers[0];
    await msg(111, qr(w.id, room.code));
    await msg(112, qr(w.id, other.code));
    // Разные смены — обе привязки живы
    expect(store.tgLinks().map(l => l.room).sort()).toEqual([room.code, other.code].sort());
    rooms.close(other.code, 'idle');
    expect(store.tgLinks().map(l => l.chatId)).toEqual([111]);
  });

  it('/lead при нескольких сменах спрашивает код', async () => {
    const { rooms, store, api, msg } = setup();
    const other = rooms.create();
    await msg(121, '/lead');
    expect(api.texts(121).at(-1)).toMatch(/код смены/);
    await msg(121, other.code.toLowerCase());
    expect(store.tgLinks()[0]).toMatchObject({ kind: 'LEAD', room: other.code });
  });

  it('пересобрали смену — тех, кого в ней нет, бот отвязывает', async () => {
    const { host, store, api, advance, desk, msg, qr } = setup();
    const w = host.engine.getState().workers.find(x => x.categoryCode === 'B2');
    await msg(131, qr(w.id));
    host.execute({ role: 'SHIFT_LEAD', login: 'chief' }, { type: 'CONFIGURE_SHIFT', b1: 5, b2: 0, catA: 1, vehicles: 2 });
    await advance(300);
    expect(store.tgLinks()).toHaveLength(0);
    expect(api.texts(131).at(-1)).toMatch(/пересобрали/);
  });

  it('после перезапуска привязки к закрытым сменам стираются', async () => {
    const { host, room, rooms, store, api, msg, qr } = setup();
    await msg(141, qr(host.engine.getState().workers[0].id));
    // Смена закрылась, пока бот не работал
    store.tgLink(142, 'LEAD', null, 'x', 1, 'ZZZZ');
    const bot2 = new LineOpsBot({ rooms, store, api, lib, now: Date.now, log: () => {} });
    bot2.restore();
    expect(store.tgLinks().map(l => l.chatId)).toEqual([141]);
    expect(bot2.chats.get(141)?.room).toBe(room.code);
  });
});
