import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RoomManager } from './rooms.mjs';
import { openStore } from './store.mjs';
import { LineOpsBot } from './bot.mjs';
import { ShiftEngine, SCENARIO_NAMES } from '../src/engine/ShiftEngine';
import { buildSvoScene, buildCustomScene } from '../src/services/mapScene';
import { renderRouteSvg } from '../src/services/routeImage';
import { buildCallTask, isAogDefect } from '../src/services/callFactory';
import { DEFECT_TYPES } from '../src/constants';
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

const lib = { renderRouteSvg, buildSvoScene, buildCustomScene, buildCallTask, isAogDefect, DEFECT_TYPES, SCENARIO_NAMES };

const setup = () => {
  let clock = 1_760_000_000_000;
  const store = openStore();
  const rooms = new RoomManager({
    store,
    createEngine: () => new ShiftEngine({ now: () => clock, rand: mulberry(7), simSpeed: 1 }),
    restoreEngine: snap => ShiftEngine.restore(snap, { now: () => clock, rand: mulberry(7) }),
    now: () => clock,
    publishMs: 100
  });
  const room = rooms.create();
  const host = room.host;
  const api = fakeApi();
  const png = vi.fn(() => new Uint8Array([137, 80, 78, 71]));
  const bot = new LineOpsBot({ rooms, store, api, lib, renderPng: png, stickers: { get: k => `st-${k}` }, now: () => clock, log: () => {} });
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
  return { host, room, rooms, store, api, bot, png, advance, desk, msg, press, qr, now: () => clock };
};

/** Вызов, который ядро отдаст одному сотруднику (B2, авионика) */
const call = (id, standId = S1, defectId = 'ATA34') => {
  const stand = new ShiftEngine().getStands().find(s => s.id === standId);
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

    // Путь, работы на борту и возврат: сообщения «на месте» и «завершены»
    for (let i = 0; i < 40 && !api.texts(41).some(t => /завершены/.test(t || '')); i++) await advance(30_000);
    const all = api.texts(41).join('\n');
    expect(all).toMatch(/Вы у борта/);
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

  it('новый вызов в два нажатия: стоянка → неисправность', async () => {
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
