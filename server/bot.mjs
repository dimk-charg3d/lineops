/**
 * ============================================================================
 * КОРПОРАТИВНЫЙ БОТ LINEOPS В TELEGRAM
 * ----------------------------------------------------------------------------
 * Бот — ещё один клиент хоста смены (host.mjs): каждый привязанный чат
 * подключается как инженер или начальник смены и получает те же данные и
 * права, что приложение и диспетчерская. Команды идут через hub.execute —
 * с теми же проверками и журналом.
 *
 * У каждой вкладки диспетчерской своя смена (rooms.mjs) со своим кодом.
 * Вход: QR из карточки сотрудника (t.me/<бот>?start=K7Q2_B1-07), ID смены
 * сообщением (K7Q2-B1-07), на тестовом стенде ещё и фамилия; начальник
 * смены — QR из меню «Ещё» (K7Q2_LEAD) или код смены. На тестовом стенде
 * /lead при единственной смене входит сразу, вне стенда код нужен всегда.
 * Неверные попытки входа ограничены: перебор кодов смены непрактичен.
 * Вне тестового стенда одного ID или кода мало: инженер вводит PIN смены, начальник
 * смены пароль своей учётной записи (как на сайте). Без настроенных паролей вход закрыт.
 * Смена закрылась — всем её чатам итог смены, кнопки убираются, привязки
 * стираются; ID закрытой смены больше не работают. Пересобрали смену и
 * человека в ней нет — его привязка тоже снимается.
 *
 * ИНЖЕНЕР
 *   — вызов: стикер, картинка маршрута (рисуется один раз на вызов) и
 *     кнопки «Принял» / «Не могу»;
 *   — AOG: тревога — повторные сигналы, пока нет ответа;
 *   — после «Принял» подпись обновляется на ходу: сколько осталось, срок;
 *     «Отказаться» с причиной; на месте и по окончании работ — сообщения;
 *   — кнопки: статус, маршрут, допуски, вызовы за смену.
 *
 * НАЧАЛЬНИК СМЕНЫ
 *   — сводка смены, активные вызовы с действиями (AOG, отмена, маршрут),
 *     свободные по категориям, новый вызов в три шага, сценарии, пауза;
 *   — сам приходит: AOG, тревога без ответа, эскалации, срыв норматива,
 *     отказы инженеров, затор в очереди.
 * ============================================================================
 */
import { ROLES } from './host.mjs';
import { safeEqual } from './auth.mjs';
import { externalWorkerId, parseShiftId, isRoomCode } from './ids.mjs';
import { CLOSE_REASON_TEXT } from './rooms.mjs';

const BTN = {
  status: '📍 Мой статус',
  route: '🗺 Мой маршрут',
  ratings: '🪪 Допуски',
  history: '📋 Вызовы за смену',
  help: '❓ Помощь',
  logout: '🚪 Выйти',
  summary: '📊 Сводка',
  calls: '🚨 Вызовы',
  shift: '👷 Смена',
  newCall: '➕ Новый вызов',
  weather: '🌤 Погода',
  scenarios: '🎬 Сценарии',
  pause: '⏯ Пауза',
  emergency: '🚨 ЧС'
};

const WORKER_KEYBOARD = {
  keyboard: [[BTN.status, BTN.route], [BTN.ratings, BTN.history], [BTN.help, BTN.logout]],
  resize_keyboard: true,
  is_persistent: true
};
const LEAD_KEYBOARD = {
  keyboard: [[BTN.summary, BTN.calls], [BTN.shift, BTN.newCall], [BTN.weather, BTN.scenarios, BTN.pause], [BTN.emergency, BTN.help, BTN.logout]],
  resize_keyboard: true,
  is_persistent: true
};

const CATEGORY_WORD = { B1: 'механик (B1)', B2: 'авионик (B2)', A: 'техник (A)' };
const CATEGORY_PLURAL = { B1: 'механики B1', B2: 'авионики B2', A: 'техники A' };
const STATUS_TEXT = {
  FREE_STATIONARY: '🟢 Свободен, на базе',
  FREE_PATROLLING: '🟢 Свободен, на перроне',
  BOARDING_VEHICLE: '🔵 Садится в машину',
  IN_TRANSIT: '🔵 В пути на вызов',
  WORKING_ON_SITE: '🟣 Работает у борта',
  RETURNING_TO_BASE: '⚪ Возвращается на базу'
};
const MCC_DECISION_TEXT = { RECTIFY: 'устранить', DEFER: 'отложить по MEL', AOG: 'AOG — борт на земле', NO_FAULT: 'дефект не подтвердился' };
const MCC_ERROR = {
  mcc_decided: 'По этому дефекту уже есть решение', mcc_not_ready: 'Осмотр ещё не закончен', not_deferrable: 'Отложить нельзя: пункт MEL не допускает',
  mel_due_required: 'Категория A: срок задаётся в кабинете', unknown_task: 'Вызов уже закрыт', shift_lead_only: 'Решение MCC — только начальник смены'
};
const PRIORITY_TEXT = { AOG: '🔴 AOG', URGENT: '🟠 срочный', ROUTINE: '⚪ плановый' };
const WITHDRAW_REASONS = ['поломка машины', 'другое срочное поручение', 'плохое самочувствие'];

/** Тревога AOG: повторы, пока инженер не ответил */
const ALARM_REPEAT_MS = 10_000;
const ALARM_MAX = 6;
/** Подпись вызова в пути обновляется не чаще */
const LIVE_EDIT_MS = 8_000;
/** Сводки начальнику: проверка состояния не чаще */
const LEAD_SCAN_MS = 1_000;
/** Неверные попытки входа: столько за окно, дальше вход закрыт до конца окна */
const LOGIN_MISS_MAX = 5;
const LOGIN_MISS_WINDOW_MS = 10 * 60_000;
/** Сколько бот ждёт PIN или пароль после кода */
const PENDING_MS = 5 * 60_000;

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const stand = label => String(label || '').replace(/^Стоянка\s*/i, '');
const clock = sec => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const minSec = sec => `${Math.floor(sec / 60)} мин ${String(Math.floor(sec % 60)).padStart(2, '0')} с`;
const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9-]+/g, ' ').trim();

export class LineOpsBot {
  /**
   * @param {{
   *   rooms: import('./rooms.mjs').RoomManager,
   *   store: any,
   *   api: { call: (method: string, params?: any, files?: any) => Promise<any> },
   *   lib: { renderRouteSvg: Function, buildSvoScene: Function, buildCustomScene: Function, buildCallTask: Function, DEFECT_TYPES: any[], SCENARIO_NAMES: Record<string, string> },
   *   renderPng?: (svg: string) => Uint8Array | Promise<Uint8Array>,
   *   stickers?: { get: (key: string) => string | null },
   *   botUsername?: string,
   *   openStand?: boolean,
   *   auth?: { engineerPin: string, checkLead: (password: string) => boolean },
   *   now?: () => number,
   *   log?: (...a: any[]) => void
   * }} deps
   */
  constructor({ rooms, store, api, lib, renderPng, stickers, botUsername = 'lineops_bot', openStand = true, auth = null, now = Date.now, log = (...a) => console.warn('[bot]', ...a) }) {
    this.rooms = rooms;
    // Всё, что бот отправил, запоминается: при выходе из смены чат очищается
    const raw = api;
    this.api = {
      call: async (method, params, files) => {
        const { keep, ...rest } = params || {};
        const r = await raw.call(method, keep === undefined ? params : rest, files);
        if (r && typeof r === 'object' && r.message_id && params?.chat_id != null && !keep) store.tgTrack(params.chat_id, r.message_id);
        return r;
      }
    };
    // Закрытие смены: итоги и «аннигиляция» её чатов, пока смена ещё жива
    rooms.onClose((room, reason) => this.#onRoomClosed(room, reason));
    this.store = store;
    this.lib = lib;
    this.renderPng = renderPng;
    this.stickers = stickers;
    this.botUsername = botUsername;
    /** Тестовый стенд: вход по фамилии и /lead без кода при единственной смене */
    this.openStand = openStand;
    /** Пароли для входа вне стенда: PIN инженеров и проверка пароля начальника смены */
    this.auth = auth;
    /** chatId → вход, ждущий PIN или пароль */
    this.pending = new Map();
    /** chatId → номер последнего входящего сообщения (чтобы удалить присланный пароль) */
    this.lastIncoming = new Map();
    /** chatId → { count, since } — неверные попытки входа */
    this.loginMisses = new Map();
    this.now = now;
    this.log = log;
    /** chatId → состояние чата */
    this.chats = new Map();
    /** Очередь отправки по чату: сообщения уходят строго по порядку */
    this.queues = new Map();
    /** file_id картинок маршрута: notificationId → file_id */
    this.photoIds = new Map();
  }

  // ===========================================================================
  // Подключение
  // ===========================================================================

  /** Восстановить привязанные чаты после перезапуска; привязки к закрытым сменам стираются */
  restore() {
    for (const l of this.store.tgLinks()) {
      const room = this.rooms.get(l.room);
      if (!room || (l.kind === 'WORKER' && !room.host.hasWorker(l.workerId))) {
        this.store.tgUnlink(l.chatId);
        continue;
      }
      this.#attach(l.chatId, room, l.kind, l.workerId, l.title);
    }
  }

  stop() {
    for (const c of this.chats.values()) this.#detach(c);
    this.chats.clear();
  }

  /** Хост смены чата; null — смена уже закрыта */
  #host(chat) {
    return this.rooms.get(chat.room)?.host ?? null;
  }

  #attach(chatId, room, kind, workerId = null, title = null) {
    const prev = this.chats.get(chatId);
    if (prev) this.#detach(prev);
    const chat = {
      chatId, kind, workerId, title, room: room.code,
      // инженер
      view: null, card: null, seen: new Set(), lastStatus: null, alarm: null, pending: false,
      // начальник
      state: null, leadSeen: null, leadScanAt: 0, leadTimer: null, newCalls: [], watch: new Map()
    };
    const client = {
      role: kind === 'LEAD' ? ROLES.SHIFT_LEAD : ROLES.ENGINEER,
      login: `tg:${chatId}`,
      workerId,
      send: msg => this.#onHubMessage(chat, msg)
    };
    chat.client = client;
    this.chats.set(chatId, chat);
    room.host.addClient(client);
    return chat;
  }

  #detach(chat) {
    this.#stopAlarm(chat);
    this.#stopEmergencyAlarm(chat);
    if (chat.leadTimer) clearTimeout(chat.leadTimer);
    chat.leadTimer = null;
    this.#host(chat)?.removeClient(chat.client);
  }

  /**
   * Снять привязку: отключить от смены, стереть из базы и очистить чат —
   * удаляются все сообщения сессии (бота и человека; Telegram даёт удалять
   * не старше 48 часов), остаётся одно последнее сообщение с текстом.
   */
  #annihilate(chat, text) {
    this.#detach(chat);
    this.chats.delete(chat.chatId);
    this.store.tgUnlink(chat.chatId);
    this.store.addEvent(this.now(), `tg:${chat.chatId}`, 'tg_unlinked', { kind: chat.kind, workerId: chat.workerId }, chat.room);
    return this.#enqueue(chat.chatId, async () => {
      await this.#wipe(chat.chatId);
      // Итог не запоминается: он остаётся в чате и после следующей очистки
      await this.#send(chat.chatId, text, { reply_markup: { remove_keyboard: true }, keep: true });
    });
  }

  /** Удалить все запомненные сообщения чата пачками по 100 */
  async #wipe(chatId) {
    const ids = this.store.tgTrail(chatId);
    this.store.tgClearTrail(chatId);
    for (let i = 0; i < ids.length; i += 100) {
      await this.api.call('deleteMessages', { chat_id: chatId, message_ids: ids.slice(i, i + 100) }).catch(() => {});
    }
  }

  /**
   * Смена закрывается: каждому её чату — итог (инженеру личный, начальнику
   * общий), стикер, затем привязка стирается. Вызывается, пока смена жива.
   */
  #onRoomClosed(room, reason) {
    const state = room.host.engine.getState();
    const why = CLOSE_REASON_TEXT[reason] || reason;
    for (const chat of [...this.chats.values()].filter(c => c.room === room.code)) {
      const summary = chat.kind === 'LEAD' ? this.#leadTotals(state) : this.#workerTotals(state, chat.workerId);
      this.#annihilate(chat,
        `🏁 <b>Смена ${room.code} закрыта</b> — ${esc(why)}.\n\n${summary}\n\n` +
        `Ваш ID этой смены больше не действует. Новая смена — по QR-коду в диспетчерской.`);
    }
  }

  #workerTotals(state, workerId) {
    const w = state.workers.find(x => x.id === workerId);
    const mine = state.notifications.filter(n => n.workerId === workerId);
    const accepted = mine.filter(n => n.status === 'ACCEPTED');
    const declined = mine.filter(n => n.status === 'DECLINED').length;
    const avg = accepted.length ? accepted.reduce((a, n) => a + n.etaMinutes, 0) / accepted.length : null;
    const inNorm = accepted.filter(n => n.etaMinutes <= 15).length;
    return `<b>Ваш итог · ${esc(w?.name || workerId)}</b>\n` +
      `📋 Вызовов: <b>${w?.dispatchedCount ?? accepted.length}</b>, принято ${accepted.length}, отказов ${declined}\n` +
      (avg != null ? `⏱ Среднее время в пути: <b>${avg.toFixed(1)} мин</b>, в нормативе 15 мин: ${inNorm} из ${accepted.length}` : 'Вызовов за смену не было.');
  }

  #leadTotals(state) {
    const all = state.allHistoricalTasks?.length ? state.allHistoricalTasks : state.tasks;
    const done = all.filter(t => t.status === 'COMPLETED').length;
    const aog = all.filter(t => t.priority === 'AOG').length;
    const within = state.dispatchStats.length ? Math.round(100 * state.dispatchStats.filter(x => x.within15).length / state.dispatchStats.length) : null;
    return `<b>Итог смены · ${clock(state.simClockSec)}</b>\n` +
      `📋 Вызовов: <b>${all.length}</b>, завершено ${done}, AOG ${aog}\n` +
      `⏱ Успевали за 15 мин: <b>${within == null ? '—' : `${within}%`}</b> (${state.dispatchStats.length} назначений)` +
      ((state.emergencyLog?.length ?? 0) + (state.emergency ? 1 : 0) > 0 ? `\n🚨 ЧС за смену: <b>${(state.emergencyLog?.length ?? 0) + (state.emergency ? 1 : 0)}</b>` : '');
  }

  #who(chat) {
    return { role: chat.client.role, login: chat.client.login, workerId: chat.workerId };
  }

  // ===========================================================================
  // Отправка
  // ===========================================================================

  #enqueue(chatId, job) {
    const prev = this.queues.get(chatId) || Promise.resolve();
    const next = prev.then(job).catch(e => this.log(`чат ${chatId}:`, e.message));
    this.queues.set(chatId, next);
    return next;
  }

  /** Дождаться всех отправок (тесты) */
  async flush() {
    for (let i = 0; i < 5; i++) await Promise.all([...this.queues.values()]);
  }

  #send(chatId, text, extra = {}) {
    return this.api.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  }

  #sticker(chatId, key) {
    const id = this.stickers?.get(key);
    return id ? this.api.call('sendSticker', { chat_id: chatId, sticker: id }).catch(() => {}) : Promise.resolve();
  }

  #edit(chatId, messageId, { caption, text, markup }) {
    const params = { chat_id: chatId, message_id: messageId, parse_mode: 'HTML', reply_markup: markup ?? { inline_keyboard: [] } };
    const p = caption != null
      ? this.api.call('editMessageCaption', { ...params, caption })
      : this.api.call('editMessageText', { ...params, text, link_preview_options: { is_disabled: true } });
    // «message is not modified» — не ошибка
    return p.catch(e => { if (!/not modified/i.test(e.message)) throw e; });
  }

  /** Фото маршрута: рисуется один раз, дальше — по file_id */
  async #sendRoutePhoto(chatId, n, caption, markup) {
    const params = { chat_id: chatId, caption, parse_mode: 'HTML', reply_markup: markup };
    const cached = this.photoIds.get(n.id);
    if (cached) return this.api.call('sendPhoto', { ...params, photo: cached });
    const png = await this.#routePng(chatId, n);
    if (!png) return this.#send(chatId, caption, { reply_markup: markup });
    const msg = await this.api.call('sendPhoto', params, { photo: { data: png, filename: `route-${stand(n.standLabel)}.png`, type: 'image/png' } });
    const sizes = msg?.photo;
    if (sizes?.length) this.photoIds.set(n.id, sizes[sizes.length - 1].file_id);
    return msg;
  }

  async #routePng(chatId, n) {
    const host = this.#host(this.chats.get(chatId) ?? {});
    if (!this.renderPng || !host || !n.waypoints || n.waypoints.length < 2) return null;
    const state = host.engine.getState();
    const task = state.tasks.find(t => t.id === n.taskId);
    const scene = state.airfieldMode === 'VDNKH'
      ? (this.lib.buildVdnkhScene ? this.lib.buildVdnkhScene() : this.lib.buildCustomScene(state.customElements || [], state.customConnections || []))
      : (state.airfieldMode === 'CUSTOM'
        ? this.lib.buildCustomScene(state.customElements || [], state.customConnections || [])
        : this.lib.buildSvoScene());
    const deadline = task?.createdAtSimSec != null ? task.createdAtSimSec + 15 * 60 : null;
    const svg = this.lib.renderRouteSvg({
      scene,
      waypoints: n.waypoints,
      standId: task?.standId,
      title: `Стоянка ${stand(n.standLabel)}`,
      subtitle: `${n.defectLabel} · ${String(n.aircraftType).split(' (')[0]}`,
      chips: [`${n.etaMinutes} мин`, `${Math.round(n.distanceMeters)} м`, /авто|машин|автопарк/i.test(n.vehicleLabel) ? 'на машине' : 'пешком'],
      footer: deadline != null ? `Прибыть до ${clock(deadline)} по регламенту 15 минут` : n.vehicleLabel,
      aog: n.priority === 'AOG'
    });
    try {
      return await this.renderPng(svg);
    } catch (e) {
      this.log('картинка маршрута:', e.message);
      return null;
    }
  }

  // ===========================================================================
  // Входящие от Telegram
  // ===========================================================================

  async handleUpdate(u) {
    if (u.callback_query) return this.#onCallback(u.callback_query);
    const m = u.message;
    if (!m?.chat || m.chat.type !== 'private' || typeof m.text !== 'string') return;
    const chatId = m.chat.id;
    const text = m.text.trim();
    this.store.tgTrack(chatId, m.message_id);
    this.lastIncoming.set(chatId, m.message_id);
    const chat = this.chats.get(chatId);

    if (text.startsWith('/start')) {
      const payload = text.slice(6).trim();
      if (payload) return this.#login(chatId, payload, m.from);
      if (chat) return this.#greet(chat);
      return this.#enqueue(chatId, () => this.#welcome(chatId, m.from));
    }
    if (text === '/lead') return this.#login(chatId, 'lead', m.from);
    if (text === '/logout' || text === BTN.logout) return this.#logout(chatId);
    if (text === '/help' || text === BTN.help) return this.#enqueue(chatId, () => this.#help(chatId, chat));

    if (!chat) return this.#login(chatId, text, m.from);
    if (chat.kind === 'WORKER') return this.#workerText(chat, text);
    return this.#leadText(chat, text);
  }

  #welcome(chatId, from) {
    const name = from?.first_name ? `, ${esc(from.first_name)}` : '';
    return this.#sticker(chatId, 'hello').then(() => this.#send(chatId,
      `Привет${name}! Это <b>LineOps</b> — корпоративный бот диспетчеризации ОТО на перроне.\n\n` +
      `Чтобы войти, <b>отсканируйте QR-код</b> в карточке сотрудника в диспетчерской или пришлите свой <b>ID смены</b> — он в карточке, например <code>K7Q2-B1-07</code>.\n\n` +
      `Начальник смены — QR «Бот начальника смены» в меню «Ещё» диспетчерской или /lead и код смены.`,
      { reply_markup: { remove_keyboard: true } }));
  }

  /** Сколько мс ещё закрыт вход после серии неверных попыток; 0 — открыт */
  #loginBlockedMs(chatId) {
    const m = this.loginMisses.get(chatId);
    if (!m) return 0;
    const left = m.since + LOGIN_MISS_WINDOW_MS - this.now();
    if (left <= 0) { this.loginMisses.delete(chatId); return 0; }
    return m.count >= LOGIN_MISS_MAX ? left : 0;
  }

  #loginMiss(chatId) {
    const m = this.loginMisses.get(chatId);
    if (!m || this.now() - m.since >= LOGIN_MISS_WINDOW_MS) this.loginMisses.set(chatId, { count: 1, since: this.now() });
    else m.count++;
  }

  async #login(chatId, raw, from) {
    const q = raw.trim();
    const title = [from?.first_name, from?.last_name].filter(Boolean).join(' ') || 'начальник смены';
    const blocked = this.#loginBlockedMs(chatId);
    if (blocked) {
      return this.#enqueue(chatId, () => this.#send(chatId,
        `Слишком много неверных попыток входа. Попробуйте через ${Math.ceil(blocked / 60_000)} мин — или отсканируйте QR-код в диспетчерской.`));
    }
    // PIN или пароль после кода смены (вне стенда); новый ID или код отменяет ожидание
    const pend = this.pending.get(chatId);
    if (pend && this.now() - pend.at < PENDING_MS && !parseShiftId(q)) return this.#credential(chatId, pend, q, from);
    this.pending.delete(chatId);
    // Неверная попытка: учитывается, отказ уходит в чат
    const miss = text => {
      this.#loginMiss(chatId);
      return this.#enqueue(chatId, () => this.#send(chatId, text));
    };
    const closed = code => miss(`Смена <b>${esc(code)}</b> закрыта или не найдена. Код и QR действующей смены — в диспетчерской.`);

    // /lead без кода: на тестовом стенде с одной сменой — сразу в неё, иначе спросить код
    if (/^(lead|chief|начальник( смены)?)$/i.test(q)) {
      const open = this.rooms.list();
      if (this.openStand && open.length === 1) return this.#bindLead(chatId, open[0], title);
      this.leadWaiting = this.leadWaiting || new Set();
      this.leadWaiting.add(chatId);
      return this.#enqueue(chatId, () => this.#send(chatId, open.length
        ? 'Пришлите <b>код смены</b> — 4 знака в шапке диспетчерской (например <code>K7Q2</code>).'
        : 'Сейчас нет открытых смен. Откройте диспетчерскую LineOps — смена начнётся сама.'));
    }
    if (this.leadWaiting?.has(chatId) && isRoomCode(q)) {
      this.leadWaiting.delete(chatId);
      const room = this.rooms.get(q);
      return room ? this.#gate(chatId, 'LEAD', room, null, title) : closed(q.toUpperCase());
    }

    // ID смены: K7Q2-B1-07, K7Q2_B1-07 (из QR), K7Q2_LEAD
    const parsed = parseShiftId(q);
    if (parsed) {
      const room = this.rooms.get(parsed.room);
      if (!room) return closed(parsed.room);
      if (parsed.lead) return this.#gate(chatId, 'LEAD', room, null, title);
      const w = room.host.engine.getState().workers.find(x => x.id === parsed.workerId);
      if (!w) return miss(`В смене ${room.code} нет сотрудника ${esc(q.toUpperCase())}.`);
      return this.#gate(chatId, 'WORKER', room, w, title);
    }

    // Фамилия: только на тестовом стенде, ищется во всех открытых сменах
    const nq = norm(q);
    let found = [];
    if (this.openStand && nq.length >= 3) {
      for (const room of this.rooms.list()) {
        const workers = room.host.engine.getState().workers;
        let hit = workers.filter(w => norm(w.name).startsWith(nq) || norm(w.name).split(' ')[0] === nq.split(' ')[0]);
        // Фамилия с инициалами сужает выбор
        const exact = hit.filter(w => norm(w.name).startsWith(nq));
        if (exact.length) hit = exact;
        found.push(...hit.map(w => ({ room, w })));
      }
    }
    if (found.length === 1) return this.#bindWorker(chatId, found[0].room, found[0].w);
    if (found.length > 1) {
      const many = new Set(found.map(f => f.room.code)).size > 1;
      return this.#enqueue(chatId, () => this.#send(chatId, 'Нашлось несколько сотрудников — кто вы?', {
        reply_markup: { inline_keyboard: found.slice(0, 10).map(({ room, w }) => [{
          text: `${w.name} · ${CATEGORY_WORD[w.categoryCode]}${many ? ` · смена ${room.code}` : ''}`,
          callback_data: `me:${room.code}:${w.id}`
        }]) }
      }));
    }
    return miss(`Не нашёл «${esc(q)}». Пришлите ID из карточки сотрудника (например <code>K7Q2-B1-07</code>) или отсканируйте QR-код.`);
  }

  /**
   * Вход по коду смены. На тестовом стенде сразу; вне его бот просит PIN инженеров
   * или пароль начальника смены: код виден на экране диспетчерской и в QR, его одного мало.
   */
  #gate(chatId, kind, room, w, title) {
    if (this.openStand) return kind === 'LEAD' ? this.#bindLead(chatId, room, title) : this.#bindWorker(chatId, room, w);
    if (!this.auth) {
      return this.#enqueue(chatId, () => this.#send(chatId, 'Вход в бота закрыт: на сервере не заданы PIN и пароли. Обратитесь к администратору стенда.'));
    }
    this.pending.set(chatId, { kind, room: room.code, workerId: w?.id ?? null, title, at: this.now() });
    return this.#enqueue(chatId, () => this.#send(chatId, kind === 'LEAD'
      ? `Смена <b>${room.code}</b>, начальник смены. Пришлите пароль учётной записи <code>chief</code>. Сообщение с паролем бот удалит.`
      : `Смена <b>${room.code}</b>, ${esc(w.name)}. Пришлите PIN инженеров. Сообщение с PIN бот удалит.`));
  }

  async #credential(chatId, pend, text, from) {
    // Сообщение с секретом не должно оставаться в чате
    const del = () => this.api.call('deleteMessage', { chat_id: chatId, message_id: this.lastIncoming?.get(chatId) }).catch(() => {});
    const ok = pend.kind === 'LEAD' ? this.auth?.checkLead(text) === true : this.auth?.engineerPin != null && safeEqual(text, this.auth.engineerPin);
    await del();
    const room = this.rooms.get(pend.room);
    if (!ok) {
      this.#loginMiss(chatId);
      this.store.addEvent(this.now(), `tg:${chatId}`, 'tg_login_failed', { kind: pend.kind }, pend.room);
      return this.#enqueue(chatId, () => this.#send(chatId, 'Неверный PIN или пароль.'));
    }
    this.pending.delete(chatId);
    if (!room) return this.#enqueue(chatId, () => this.#send(chatId, `Смена <b>${esc(pend.room)}</b> уже закрыта.`));
    if (pend.kind === 'LEAD') return this.#bindLead(chatId, room, pend.title);
    const w = room.host.engine.getState().workers.find(x => x.id === pend.workerId);
    return w ? this.#bindWorker(chatId, room, w) : this.#enqueue(chatId, () => this.#send(chatId, 'Сотрудника уже нет в смене.'));
  }

  #bindLead(chatId, room, title) {
    this.loginMisses.delete(chatId);
    this.store.tgLink(chatId, 'LEAD', null, title, this.now(), room.code);
    this.store.addEvent(this.now(), `tg:${chatId}`, 'tg_login', { kind: 'LEAD' }, room.code);
    const chat = this.#attach(chatId, room, 'LEAD', null, title);
    return this.#greet(chat);
  }

  #bindWorker(chatId, room, w) {
    this.loginMisses.delete(chatId);
    this.store.tgLink(chatId, 'WORKER', w.id, w.name, this.now(), room.code);
    this.store.addEvent(this.now(), `tg:${chatId}`, 'tg_login', { kind: 'WORKER', workerId: w.id }, room.code);
    // Тот же сотрудник той же смены в другом чате — отвязать: вызовы приходят в один телефон
    for (const [id, c] of this.chats) {
      if (id !== chatId && c.kind === 'WORKER' && c.room === room.code && c.workerId === w.id) {
        this.#annihilate(c, 'Вход под этим сотрудником выполнен с другого телефона. Здесь вызовы больше не приходят.');
      }
    }
    const chat = this.#attach(chatId, room, 'WORKER', w.id, w.name);
    return this.#greet(chat);
  }

  #greet(chat) {
    const { chatId } = chat;
    if (chat.kind === 'LEAD') {
      return this.#enqueue(chatId, async () => {
        await this.#sticker(chatId, 'hello');
        await this.#send(chatId,
          `Вы вошли как <b>начальник смены</b> · смена <b>${chat.room}</b>.\n\n` +
          `Сюда сами приходят: AOG, тревога без ответа, эскалации, срыв норматива 15 минут, отказы инженеров, ЧС и отбой.\n` +
          `Кнопки внизу — сводка, вызовы, смена, новый вызов, сценарии, ЧС.`,
          { reply_markup: LEAD_KEYBOARD });
        await this.#summary(chat);
      });
    }
    const w = this.#me(chat);
    return this.#enqueue(chatId, async () => {
      await this.#sticker(chatId, 'hello');
      await this.#send(chatId,
        `Вы вошли как <b>${esc(w?.name || chat.workerId)}</b> · ${CATEGORY_WORD[w?.categoryCode] || ''}\n` +
        `ID: <code>${esc(externalWorkerId(chat.room, chat.workerId))}</code> · смена <b>${chat.room}</b>\n\n` +
        `Вызовы будут приходить сюда: маршрут картинкой и кнопки <b>«Принял»</b> / <b>«Не могу»</b>. ` +
        `На AOG и ЧС бот подаёт тревогу, пока вы не ответите; при ЧС — с маршрутом до укрытия.`,
        { reply_markup: WORKER_KEYBOARD });
    });
  }

  #help(chatId, chat) {
    if (chat?.kind === 'LEAD') {
      return this.#send(chatId,
        `<b>Начальник смены</b>\n` +
        `${BTN.summary} — что происходит на смене\n${BTN.calls} — активные вызовы, AOG, отмена, маршрут\n` +
        `${BTN.shift} — кто свободен по категориям\n${BTN.newCall} — стоянка → система ВС → неисправность, бригаду подберёт система\n` +
        `${BTN.scenarios} — готовые ситуации для проверки\n${BTN.pause} — остановить или продолжить время смены\n${BTN.emergency} — объявить ЧС, перекличка, отбой\n\n/logout — выйти`,
        { reply_markup: LEAD_KEYBOARD });
    }
    if (chat?.kind === 'WORKER') {
      return this.#send(chatId,
        `<b>Инженер</b>\nНа вызов отвечайте кнопками под картинкой маршрута.\n\n` +
        `${BTN.status} — где вы и что делаете\n${BTN.route} — картинка маршрута текущего вызова\n` +
        `${BTN.ratings} — допуски на типы ВС и сроки\n${BTN.history} — ваши вызовы за смену\n\n/logout — выйти`,
        { reply_markup: WORKER_KEYBOARD });
    }
    return this.#welcome(chatId);
  }

  #logout(chatId) {
    const chat = this.chats.get(chatId);
    if (chat) return this.#annihilate(chat, 'Вы вышли. Чтобы войти снова — пришлите ID или отсканируйте QR-код.');
    this.store.tgUnlink(chatId);
    return this.#enqueue(chatId, () => this.#send(chatId, 'Вы и так не в смене. Чтобы войти — пришлите ID или отсканируйте QR-код.', { reply_markup: { remove_keyboard: true } }));
  }

  async #onCallback(cq) {
    const chatId = cq.message?.chat?.id;
    const data = String(cq.data || '');
    const answer = (text, alert = false) => this.api.call('answerCallbackQuery', { callback_query_id: cq.id, text, show_alert: alert }).catch(() => {});
    if (!chatId) return answer();

    if (data.startsWith('me:')) {
      // Выбор себя из найденных по фамилии — только там, где вход по фамилии есть
      if (!this.openStand) return answer();
      const [, code, workerId] = data.split(':');
      const room = this.rooms.get(code);
      const w = room?.host.engine.getState().workers.find(x => x.id === workerId);
      await answer();
      return w ? this.#bindWorker(chatId, room, w) : this.#send(chatId, 'Этой смены или сотрудника уже нет.');
    }
    const chat = this.chats.get(chatId);
    if (!chat || !this.#host(chat)) return answer('Сначала войдите: пришлите ID из карточки сотрудника', true);
    return chat.kind === 'WORKER' ? this.#workerCallback(chat, cq, data, answer) : this.#leadCallback(chat, cq, data, answer);
  }

  // ===========================================================================
  // Сообщения хоста
  // ===========================================================================

  #onHubMessage(chat, msg) {
    if (chat.kind === 'WORKER') {
      if (msg.t !== 'snapshot') return;
      chat.view = msg;
      this.#scheduleWorker(chat);
      return;
    }
    if (msg.t === 'state') {
      chat.state = msg.state;
      this.#scheduleLead(chat);
    } else if (msg.t === 'alert') {
      this.#enqueue(chat.chatId, async () => {
        await this.#sticker(chat.chatId, 'aog');
        await this.#send(chat.chatId,
          `🚨 <b>AOG без ответа</b> · стоянка <b>${esc(stand(msg.standLabel))}</b>\n` +
          `${esc(msg.workerName)} не ответил на тревогу. Система передаёт вызов следующему.`,
          { reply_markup: { inline_keyboard: [[{ text: 'Открыть вызов', callback_data: `t:${msg.taskId}` }]] } });
      });
    }
  }

  // ===========================================================================
  // ИНЖЕНЕР
  // ===========================================================================

  #me(chat) {
    return chat.view?.workers?.[0] || this.#host(chat)?.engine.getState().workers.find(w => w.id === chat.workerId) || null;
  }

  /** Снимки приходят часто — обрабатывается последний, по одному за раз */
  #scheduleWorker(chat) {
    if (chat.pending) return;
    chat.pending = true;
    this.#enqueue(chat.chatId, async () => {
      chat.pending = false;
      await this.#syncWorker(chat);
    });
  }

  async #syncWorker(chat) {
    const v = chat.view;
    if (!v) return;
    const me = v.workers[0];
    const { chatId } = chat;
    // Смену пересобрали (состав, сброс, дефицит): этого человека в ней больше нет
    if (!me || (chat.title && me.name !== chat.title)) {
      this.#annihilate(chat, `Смену <b>${chat.room}</b> пересобрали — вас в ней больше нет. Ваш прежний ID не действует; новый — в карточке сотрудника в диспетчерской.`);
      return;
    }
    const mine = v.notifications;

    // ЧС — раньше вызовов: тревога и маршрут до укрытия
    await this.#syncEmergency(chat, v, me);

    // Новые вызовы
    for (const n of mine) {
      if (chat.seen.has(n.id)) continue;
      chat.seen.add(n.id);
      if (n.status !== 'SENT' && n.status !== 'ACCEPTED') continue;
      await this.#newCall(chat, n);
    }

    const card = chat.card;
    if (!card) { chat.lastStatus = me?.status ?? null; return; }
    const n = mine.find(x => x.id === card.notifId);
    const task = v.tasks.find(t => t.id === card.taskId);
    if (!n) { chat.card = null; return; }

    if (n.status === 'DECLINED' || n.status === 'CANCELLED') {
      this.#stopAlarm(chat);
      const why = n.status === 'CANCELLED' ? 'снят диспетчером' : n.closeReason?.startsWith('нет ответа') ? 'нет ответа — передан другому' : 'отказ';
      await this.#edit(chatId, card.messageId, { caption: this.#caption(n, me, task, v.simClockSec, `❌ Вызов ${why}${n.closeReason && n.status === 'CANCELLED' ? `: ${esc(n.closeReason)}` : ''}`) });
      if (n.status === 'CANCELLED') await this.#sticker(chatId, 'cancel');
      chat.card = null;
      return;
    }

    if (n.status === 'ACCEPTED') {
      this.#stopAlarm(chat);
      if (card.stage === 'SENT') {
        card.stage = 'GO';
        await this.#sticker(chatId, 'go');
      }
      if (task?.partPlan?.mode === 'COURIER' && task.partPlan.delivered && !card.partDeliveredAlert) {
        card.partDeliveredAlert = true;
        const partName = task.part?.name || task.partPlan.partName;
        await this.#send(chatId,
          `📦 <b>Шаттл доставил деталь к борту!</b>\n` +
          `Стоянка: <b>${esc(stand(n.standLabel))}</b>\n` +
          `Деталь: <b>${esc(partName)}</b>`,
          { reply_markup: { inline_keyboard: [[{ text: '📦 Деталь получил', callback_data: `pr:${task.id}` }]] } });
      }
      if (me?.status === 'WORKING_ON_SITE' && card.stage !== 'ONSITE') {
        card.stage = 'ONSITE';
        await this.#edit(chatId, card.messageId, { caption: this.#caption(n, me, task, v.simClockSec, '🛠 На месте. Идут работы на борту.') });
        await this.#sticker(chatId, 'work');
        await this.#send(chatId, `🛠 Вы у борта, стоянка <b>${esc(stand(n.standLabel))}</b>. Работы начаты — нажмите кнопку ниже по завершении.`,
          { reply_markup: { inline_keyboard: [[{ text: '✅ Работы выполнены', callback_data: `fw:${task.id}` }]] } });
        return;
      }
      // Осмотр закончен: что нашли (решение MCC). Без ответа за минуту — «подтверждён»
      if (task?.mcc?.phase === 'FINDING' && !card.findingAsked) {
        card.findingAsked = true;
        await this.#send(chatId, `🔍 <b>Осмотр закончен</b> · стоянка <b>${esc(stand(n.standLabel))}</b>\nЧто нашли?`, { reply_markup: { inline_keyboard: [
          [{ text: '🛠 Дефект подтверждён', callback_data: `fi:CONFIRMED:${task.id}` }],
          [{ text: '🔴 Вылет невозможен (AOG)', callback_data: `fi:AOG:${task.id}` }],
          [{ text: '✅ Дефект не подтвердился', callback_data: `fi:NOT_CONFIRMED:${task.id}` }]
        ] } });
      }
      if (task?.mcc?.phase === 'PENDING' && !card.mccPendingNotice) {
        card.mccPendingNotice = true;
        await this.#send(chatId, `⏳ Деталь придёт нескоро — предложено отложить дефект по MEL${task.mcc.mel ? ` (кат. ${task.mcc.mel})` : ''}. Решает MCC, оставайтесь у борта.`, { disable_notification: true });
      }
      if ((!task || task.status === 'COMPLETED' || task.status === 'AWAITING_CLOSE') && card.stage !== 'DONE') {
        // Задачи больше нет среди активных либо работы завершены: дефект отложен по MEL, не подтвердился или работы выполнены
        card.stage = 'DONE';
        const done = n.closure === 'DEFERRED' ? '🗂 Дефект отложен по MEL' : n.closure === 'NO_FAULT' ? '✅ Дефект не подтвердился' : '✅ Работы завершены';
        await this.#edit(chatId, card.messageId, { caption: this.#caption(n, me, null, v.simClockSec, done) });
        await this.#sticker(chatId, 'done');
        await this.#send(chatId, n.closure === 'DEFERRED'
          ? `🗂 Стоянка <b>${esc(stand(n.standLabel))}</b>: решение MCC — дефект отложен по MEL, ВС допущено. Вы свободны.`
          : n.closure === 'NO_FAULT'
            ? `✅ Стоянка <b>${esc(stand(n.standLabel))}</b>: дефект не подтвердился, ВС допущено. Вы свободны.`
            : `✅ Работы на стоянке <b>${esc(stand(n.standLabel))}</b> завершены. Спасибо!\nВозвращайтесь на базу — следующий вызов придёт сюда.`);
        chat.card = null;
        return;
      }
      if (card.stage === 'GO' && this.now() - card.editedAt >= LIVE_EDIT_MS) {
        card.editedAt = this.now();
        await this.#edit(chatId, card.messageId, { caption: this.#caption(n, me, task, v.simClockSec), markup: this.#goKeyboard(n, me, task, chat) });
      }
    }
    chat.lastStatus = me?.status ?? null;
  }

  async #newCall(chat, n) {
    const { chatId } = chat;
    const v = chat.view;
    const me = v.workers[0];
    const task = v.tasks.find(t => t.id === n.taskId);
    // Прежняя карточка, если осталась, больше не активна
    if (chat.card) { this.#stopAlarm(chat); chat.card = null; }
    await this.#sticker(chatId, n.priority === 'AOG' ? 'aog' : 'call');
    const markup = n.status === 'SENT' ? this.#replyKeyboard(n) : this.#goKeyboard(n, me, task, chat);
    const msg = await this.#sendRoutePhoto(chatId, n, this.#caption(n, me, task, v.simClockSec), markup);
    chat.card = { notifId: n.id, taskId: n.taskId, messageId: msg?.message_id, stage: n.status === 'SENT' ? 'SENT' : 'GO', editedAt: this.now() };
    if (n.priority === 'AOG' && n.status === 'SENT') this.#startAlarm(chat, n);
  }

  /**
   * ЧС: каждому на смене. В зоне — тревога с картинкой маршрута до укрытия и повторами, пока нет
   * ответа (как у AOG); вне зоны — предупреждение не входить. Отбой — отдельным сообщением.
   */
  async #syncEmergency(chat, v, me) {
    const e = v.emergencies?.[0];
    const { chatId } = chat;
    if (!e) {
      if (chat.emergency) {
        this.#stopEmergencyAlarm(chat);
        await this.#send(chatId, `✅ <b>Отбой ЧС</b> «${esc(chat.emergency.label)}». Вызовы снова в работе: следующий придёт сюда.`);
        chat.emergency = null;
      }
      return;
    }
    if (chat.emergency?.id !== e.id) {
      chat.emergency = { id: e.id, label: e.label };
      if (!e.affected) {
        await this.#send(chatId, `⚠️ <b>ЧС: ${esc(e.label)}</b>${e.reason ? ` · ${esc(e.reason)}` : ''}
Зона: <b>${esc(e.zoneText)}</b>. Вы вне зоны — не входите в неё. Вызовы вне зоны идут как обычно.`);
        return;
      }
      await this.#sticker(chatId, 'aog');
      const caption = this.#emergencyText(e);
      const markup = this.#emergencyKeyboard(e);
      const png = await this.#shelterPng(chatId, e, me);
      if (png) await this.api.call('sendPhoto', { chat_id: chatId, caption, parse_mode: 'HTML', reply_markup: markup }, { photo: { data: png, filename: 'shelter.png', type: 'image/png' } });
      else await this.#send(chatId, caption, { reply_markup: markup });
      if (e.state !== 'SHELTERED' && !e.acked) this.#startEmergencyAlarm(chat);
      return;
    }
    if (e.acked || e.state === 'SHELTERED') this.#stopEmergencyAlarm(chat);
  }

  #emergencyText(e) {
    return `🚨🚨 <b>ЧС: ${esc(e.label)}</b>${e.reason ? ` · ${esc(e.reason)}` : ''}
` +
      `Зона: ${esc(e.zoneText)}. Работы прекратить, немедленно в укрытие <b>${esc(e.shelterLabel)}</b>.
` +
      `Вызовы на паузе до отбоя. Отметьтесь 👇`;
  }

  #emergencyKeyboard(e) {
    return { inline_keyboard: [[{ text: '✅ Принял, иду в укрытие', callback_data: `ea:${e.id}` }], [{ text: '🛡 Я в укрытии', callback_data: `es:${e.id}` }]] };
  }

  async #shelterPng(chatId, e, me) {
    const host = this.#host(this.chats.get(chatId) ?? {});
    const path = me?.pathWaypoints;
    if (!this.renderPng || !host || !path || path.length < 2) return null;
    const state = host.engine.getState();
    const scene = state.airfieldMode === 'VDNKH'
      ? (this.lib.buildVdnkhScene ? this.lib.buildVdnkhScene() : this.lib.buildCustomScene(state.customElements || [], state.customConnections || []))
      : (state.airfieldMode === 'CUSTOM'
        ? this.lib.buildCustomScene(state.customElements || [], state.customConnections || [])
        : this.lib.buildSvoScene());
    const svg = this.lib.renderRouteSvg({
      scene, waypoints: path, title: `Укрытие ${e.shelterLabel}`, subtitle: `ЧС: ${e.label}`,
      chips: ['в укрытие', e.zoneText], footer: 'Оставайтесь в укрытии до отбоя', aog: true, badge: 'ЧС'
    });
    try { return await this.renderPng(svg); } catch (err) { this.log('картинка укрытия:', err.message); return null; }
  }

  #startEmergencyAlarm(chat) {
    this.#stopEmergencyAlarm(chat);
    let count = 0;
    chat.emergencyAlarm = setInterval(() => {
      const cur = chat.view?.emergencies?.[0];
      if (!cur || cur.acked || cur.state === 'SHELTERED' || ++count > ALARM_MAX) { this.#stopEmergencyAlarm(chat); return; }
      this.#enqueue(chat.chatId, () => this.#send(chat.chatId, this.#emergencyText(cur), { reply_markup: this.#emergencyKeyboard(cur) }));
    }, ALARM_REPEAT_MS);
  }

  #stopEmergencyAlarm(chat) {
    if (chat.emergencyAlarm) clearInterval(chat.emergencyAlarm);
    chat.emergencyAlarm = null;
  }

  #replyKeyboard(n) {
    return { inline_keyboard: [[{ text: '✅ Принял', callback_data: `a:${n.id}` }, { text: '❌ Не могу', callback_data: `d:${n.id}` }]] };
  }

  #goKeyboard(n, me, task, chat) {
    const canWithdraw = me && (me.status === 'IN_TRANSIT' || me.status === 'BOARDING_VEHICLE');
    const rows = [];
    const row = [{ text: '🔄 Обновить', callback_data: `u:${n.id}` }];
    if (canWithdraw) row.push({ text: '🚫 Отказаться', callback_data: `w:${n.id}` });
    rows.push(row);
    if (task?.partPlan?.delivered && !chat?.partReceivedAck?.has(task.id)) {
      rows.push([{ text: '📦 Деталь получил', callback_data: `pr:${task.id}` }]);
    }
    return { inline_keyboard: rows };
  }

  /** Подпись к картинке маршрута: что, где, как ехать, сколько осталось */
  #caption(n, me, task, simSec, footer) {
    const deadline = task?.createdAtSimSec != null ? task.createdAtSimSec + 15 * 60 : null;
    const lines = [
      `${n.priority === 'AOG' ? '🚨 <b>AOG — борт не может вылететь</b>\n' : ''}<b>Вызов ОТО · стоянка ${esc(stand(n.standLabel))}</b>`,
      `${esc(n.defectLabel)}`,
      `✈️ ${esc(String(n.aircraftType).split(' (')[0])}`,
      `🧭 ${esc(n.vehicleLabel)} · ${Math.round(n.distanceMeters)} м · ${n.etaMinutes} мин`,
      `📍 Старт: ${esc(n.startLocationText)}`
    ];
    if (task?.partPlan && task.partPlan.mode !== 'NONE') {
      const p = task.partPlan;
      if (p.mode === 'COURIER') {
        lines.push(p.delivered
          ? `📦 Деталь: <b>${esc(p.partName)}</b> доставлена к борту ✅`
          : `📦 Деталь: <b>${esc(p.partName)}</b> в пути (шаттл ${esc(p.courierLabel || 'ЗИП')}, ~${p.partEtaMin} мин)`);
      } else if (p.mode === 'VIA_STORE') {
        const isCarrier = p.carrierWorkerId === me?.id;
        lines.push(p.delivered
          ? `📦 Деталь: <b>${esc(p.partName)}</b> получена на складе ✅`
          : isCarrier
            ? `📦 Деталь: заберите на складе ЗИП <b>${esc(p.storeLabel || '')}</b> по пути`
            : `📦 Деталь: везёт ${esc(p.carrierName || 'коллега')} через склад ЗИП`);
      }
    } else if (n.partNote) {
      lines.push(`📦 ${esc(n.partNote)}`);
    }
    if (deadline != null) lines.push(`⏱ Прибыть до <b>${clock(deadline)}</b> (регламент 15 мин)`);
    if (n.status === 'ACCEPTED' && n.respondedAtSimSec != null && !footer) {
      const arrive = n.respondedAtSimSec + n.etaMinutes * 60;
      if (me?.status === 'BOARDING_VEHICLE') lines.push('\n🔵 Получаете машину и инструмент');
      else lines.push(`\n🔵 <b>В пути.</b> Осталось ~${minSec(Math.max(0, arrive - simSec))} · прибытие ${clock(arrive)}`);
    }
    if (n.status === 'SENT' && !footer) lines.push('\nОтветьте, пожалуйста 👇');
    if (footer) lines.push(`\n${footer}`);
    return lines.join('\n').slice(0, 1024);
  }

  #startAlarm(chat, n) {
    this.#stopAlarm(chat);
    let count = 0;
    const tick = () => {
      const cur = chat.view?.notifications.find(x => x.id === n.id);
      if (!cur || cur.status !== 'SENT' || ++count > ALARM_MAX) { this.#stopAlarm(chat); return; }
      this.#enqueue(chat.chatId, () => this.#send(chat.chatId,
        `🚨🚨 <b>ТРЕВОГА AOG</b> · стоянка <b>${esc(stand(n.standLabel))}</b>\nОтветьте на вызов — без ответа его передадут другому.`,
        { reply_markup: this.#replyKeyboard(n) }));
    };
    chat.alarm = setInterval(tick, ALARM_REPEAT_MS);
  }

  #stopAlarm(chat) {
    if (chat.alarm) clearInterval(chat.alarm);
    chat.alarm = null;
  }

  async #workerCallback(chat, cq, data, answer) {
    const [op, id, extra] = data.split(':');
    const who = this.#who(chat);
    if (op === 'fi') {
      const err = this.#host(chat).execute(who, { type: 'MCC_FINDING', taskId: extra, finding: id });
      if (err) return answer(err === 'not_inspecting' ? 'Осмотр по этому вызову уже не идёт' : 'Не получилось отметить', true);
      if (cq.message?.message_id) await this.api.call('editMessageReplyMarkup', { chat_id: chat.chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      return answer(id === 'AOG' ? '🔴 AOG объявлен' : id === 'NOT_CONFIRMED' ? '✅ Отмечено: дефект не подтвердился' : '🛠 Отмечено: дефект подтверждён');
    }
    if (op === 'ea' || op === 'es') {
      const err = this.#host(chat).execute(who, { type: 'EMERGENCY_ACK', sheltered: op === 'es' });
      if (err) return answer(err === 'no_emergency' ? 'ЧС уже снята' : 'Не получилось отметиться', true);
      this.#stopEmergencyAlarm(chat);
      if (op === 'es' && cq.message?.message_id) {
        await this.api.call('editMessageReplyMarkup', { chat_id: chat.chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      }
      return answer(op === 'es' ? '🛡 Отмечено: вы в укрытии' : '✅ Принято. Идите в укрытие и отметьтесь там');
    }
    if (op === 'a' || op === 'd') {
      const err = this.#host(chat).execute(who, { type: 'RESPOND', notificationId: id, accept: op === 'a' });
      if (err) return answer(err === 'not_pending' ? 'На этот вызов уже есть ответ' : 'Не получилось — вызов снят или передан', true);
      if (cq.message?.text && /ТРЕВОГА/.test(cq.message.text)) {
        await this.api.call('editMessageReplyMarkup', { chat_id: chat.chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      }
      this.#stopAlarm(chat);
      return answer(op === 'a' ? '✅ Принято. Маршрут на картинке' : 'Отказ передан диспетчеру');
    }
    if (op === 'w') {
      await answer();
      return this.api.call('editMessageReplyMarkup', {
        chat_id: chat.chatId, message_id: cq.message.message_id,
        reply_markup: { inline_keyboard: [
          ...WITHDRAW_REASONS.map((r, i) => [{ text: `🚫 ${r}`, callback_data: `wr:${id}:${i}` }]),
          [{ text: '↩ Продолжаю', callback_data: `u:${id}` }]
        ] }
      }).catch(() => {});
    }
    if (op === 'wr') {
      const reason = WITHDRAW_REASONS[Number(extra)] || 'не может продолжить';
      const err = this.#host(chat).execute(who, { type: 'WITHDRAW', notificationId: id, reason });
      return answer(err ? 'Отказаться можно только в пути' : 'Отказ принят — ваше место займёт ближайший свободный', !!err);
    }
    if (op === 'u') {
      await answer('Обновлено');
      const v = chat.view;
      const n = v?.notifications.find(x => x.id === id);
      if (!n || !chat.card || chat.card.notifId !== id) return;
      const task = v.tasks.find(t => t.id === n.taskId);
      chat.card.editedAt = this.now();
      return this.#edit(chat.chatId, chat.card.messageId, { caption: this.#caption(n, v.workers[0], task, v.simClockSec), markup: n.status === 'SENT' ? this.#replyKeyboard(n) : this.#goKeyboard(n, v.workers[0], task, chat) });
    }
    if (op === 'fw') {
      const err = this.#host(chat).execute(who, { type: 'FINISH_WORK', taskId: id });
      if (err) return answer('Не получилось отметить завершение', true);
      if (cq.message?.message_id) {
        await this.api.call('editMessageReplyMarkup', {
          chat_id: chat.chatId,
          message_id: cq.message.message_id,
          reply_markup: { inline_keyboard: [] }
        }).catch(() => {});
      }
      return answer('✅ Работы завершены. Доклад передан диспетчеру.');
    }
    if (op === 'pr') {
      if (!chat.partReceivedAck) chat.partReceivedAck = new Set();
      chat.partReceivedAck.add(id);
      await answer('✅ Получение детали подтверждено');
      if (cq.message?.message_id) {
        await this.api.call('editMessageReplyMarkup', {
          chat_id: chat.chatId,
          message_id: cq.message.message_id,
          reply_markup: { inline_keyboard: [] }
        }).catch(() => {});
      }
      return;
    }
    return answer();
  }

  #workerText(chat, text) {
    const { chatId } = chat;
    const me = this.#me(chat);
    const v = chat.view;
    if (text === BTN.status || text === '/status') {
      return this.#enqueue(chatId, () => {
        if (!me) return this.#send(chatId, 'Вас нет в текущей смене — смену пересобрали. Войдите заново: пришлите ID.');
        const state = this.#host(chat).engine.getState();
        const task = me.currentTaskId ? state.tasks.find(t => t.id === me.currentTaskId) : null;
        return this.#send(chatId,
          `<b>${esc(me.name)}</b> · ${CATEGORY_WORD[me.categoryCode]}\n${me.homingToBase && me.status === 'FREE_PATROLLING' ? '🟢 Свободен, идёт на базу' : STATUS_TEXT[me.status] || me.status}\n` +
          `🏠 База: ${esc(this.#facilityName(chat, me.baseId))}\n🚐 ${me.vehicle === 'APRON_VEHICLE' ? 'Закреплён спецавтомобиль' : 'Пешком'}\n` +
          `📋 Вызовов за смену: ${me.dispatchedCount || 0}\n` +
          (task ? `\nСейчас: стоянка <b>${esc(stand(task.standLabel))}</b> — ${esc(task.defectLabel || task.categoryLabel)}` : '\nВызова сейчас нет.') +
          (r => (!state.emergency ? '' : r
            ? `\n🚨 ЧС «${esc(state.emergency.label)}»: ${r.state === 'SHELTERED' ? `вы в укрытии ${esc(r.shelterLabel)}, ждите отбоя` : `немедленно в укрытие ${esc(r.shelterLabel)}`}`
            : `\n⚠️ ЧС «${esc(state.emergency.label)}»: вы вне зоны, не входите в неё`))(state.emergency?.roll.find(x => x.workerId === me.id)) +
          `\n🕐 Время смены: ${clock(state.simClockSec)}`);
      });
    }
    if (text === BTN.route || text === '/route') {
      return this.#enqueue(chatId, () => {
        const n = v?.notifications.find(x => x.id === chat.card?.notifId);
        if (!n) return this.#send(chatId, 'Активного вызова нет — маршрута тоже. Он придёт вместе с вызовом.');
        const task = v.tasks.find(t => t.id === n.taskId);
        return this.#sendRoutePhoto(chatId, n, this.#caption(n, v.workers[0], task, v.simClockSec));
      });
    }
    if (text === BTN.ratings || text === '/ratings') {
      return this.#enqueue(chatId, () => {
        const ratings = me?.ratings || [];
        const today = '2026-10-12';
        const lines = ratings.length
          ? ratings.map(r => `${r.validUntil < today ? '🔴' : '🟢'} ${esc(r.aircraftTypes.map(t => t.replace(/^(Airbus|Boeing)\s+/, '')).join(', '))} — ${r.validUntil < today ? 'истёк' : 'до'} ${r.validUntil.split('-').reverse().join('.')}`)
          : ['Ограничений по типам ВС нет.'];
        return this.#send(chatId, `<b>Допуски на типы ВС</b>\n${lines.join('\n')}`);
      });
    }
    if (text === BTN.history || text === '/history') {
      return this.#enqueue(chatId, () => {
        const list = (v?.notifications || []).slice(0, 12);
        if (!list.length) return this.#send(chatId, 'За эту смену вызовов ещё не было.');
        const mark = { SENT: '⏳', ACCEPTED: '✅', DECLINED: '❌', CANCELLED: '⚪' };
        return this.#send(chatId, `<b>Вызовы за смену</b>\n` + list.map(n => `${mark[n.status] || '•'} ${clock(n.sentAtSimSec)} · ${esc(stand(n.standLabel))} · ${esc(n.defectLabel)}`).join('\n'));
      });
    }
    return this.#enqueue(chatId, () => this.#send(chatId, 'Кнопки внизу — статус, маршрут, допуски, вызовы. Вызовы приходят сами.', { reply_markup: WORKER_KEYBOARD }));
  }

  #facilityName(chat, id) {
    return this.#host(chat).engine.getFacilities().find(f => f.id === id)?.name || id;
  }

  // ===========================================================================
  // НАЧАЛЬНИК СМЕНЫ
  // ===========================================================================

  #scheduleLead(chat) {
    if (chat.leadTimer) return;
    const wait = Math.max(0, LEAD_SCAN_MS - (this.now() - chat.leadScanAt));
    chat.leadTimer = setTimeout(() => {
      chat.leadTimer = null;
      chat.leadScanAt = this.now();
      this.#enqueue(chat.chatId, () => this.#scanLead(chat));
    }, wait);
  }

  /** ЧС начальнику: объявлена, все в укрытии, отбой с итогом переклички */
  async #leadEmergency(chat, s) {
    const was = chat.leadEm ?? { id: null, all: false };
    const e = s.emergency;
    if (was.id && was.id !== e?.id) {
      const done = (s.emergencyLog ?? []).find(x => x.id === was.id);
      if (done) {
        const sh = done.roll.filter(r => r.state === 'SHELTERED').length;
        await this.#send(chat.chatId, `🛡 <b>Отбой ЧС</b> «${esc(done.label)}» через ${minSec((done.clearedSimSec ?? s.simClockSec) - done.declaredSimSec)}. В укрытии были ${sh} из ${done.roll.length}${done.allShelteredSimSec != null ? `, все за ${minSec(done.allShelteredSimSec - done.declaredSimSec)}` : ''}. Вызовы снова в подборе.`);
      }
    }
    if (e && was.id !== e.id) {
      await this.#sticker(chat.chatId, 'aog');
      await this.#send(chat.chatId, `🚨 <b>ЧС: ${esc(e.label)}</b>${e.reason ? ` · ${esc(e.reason)}` : ''}\nВ укрытие: ${e.roll.length} чел., вызовов на паузе: ${e.heldTasks ?? 0}.`,
        { reply_markup: { inline_keyboard: [[{ text: '👥 Перекличка', callback_data: 'em:roll' }, { text: '🛡 Отбой', callback_data: 'em:off' }]] } });
    }
    if (e && e.allShelteredSimSec != null && !(was.id === e.id && was.all)) {
      await this.#send(chat.chatId, `✅ <b>Все в укрытии</b>: ${e.roll.length} чел. за ${minSec(e.allShelteredSimSec - e.declaredSimSec)}.`);
    }
    chat.leadEm = { id: e?.id ?? null, all: e?.allShelteredSimSec != null };
  }

  /** Что из происходящего стоит сообщить начальнику */
  async #scanLead(chat) {
    const s = chat.state;
    if (!s) return;
    const { chatId } = chat;
    const active = s.tasks.filter(t => t.status !== 'COMPLETED');
    // Первый снимок — точка отсчёта, о старом не сообщаем
    if (!chat.leadSeen) {
      chat.leadEm = { id: s.emergency?.id ?? null, all: s.emergency?.allShelteredSimSec != null };
      chat.leadSeen = { tasks: new Set(s.tasks.map(t => t.id)), esc: new Set(active.filter(t => t.escalation).map(t => t.id)), late: new Set(), lateRisk: new Set(), notes: new Set(s.notifications.map(n => n.id + n.status)), queueAt: null, mcc: new Set(active.filter(t => t.mcc?.phase === 'PENDING').map(t => t.id)) };
      return;
    }
    const seen = chat.leadSeen;
    await this.#leadEmergency(chat, s);
    const fresh = s.tasks.filter(t => !seen.tasks.has(t.id));
    for (const t of fresh) seen.tasks.add(t.id);
    for (const t of fresh.filter(t => t.priority === 'AOG')) {
      await this.#sticker(chatId, 'aog');
      await this.#send(chatId, `🚨 <b>Новый AOG</b> · стоянка <b>${esc(stand(t.standLabel))}</b>\n${esc(t.defectLabel || t.categoryLabel)} · ${esc(String(t.aircraftType).split(' (')[0])}`,
        { reply_markup: { inline_keyboard: [[{ text: 'Открыть вызов', callback_data: `t:${t.id}` }]] } });
    }
    const routine = fresh.filter(t => t.priority !== 'AOG');
    if (routine.length) {
      await this.#send(chatId, `🆕 ${routine.length === 1 ? 'Новый вызов' : `Новые вызовы (${routine.length})`}: ` +
        routine.slice(0, 8).map(t => `<b>${esc(stand(t.standLabel))}</b> ${esc(t.defectLabel || '')}`).join('; '),
        { disable_notification: true });
    }

    // Назначения по вызовам, созданным из бота
    for (const [taskId, info] of chat.watch) {
      const t = s.tasks.find(x => x.id === taskId);
      if (!t) { chat.watch.delete(taskId); continue; }
      if (t.crew.length && !info.reported) {
        info.reported = true;
        await this.#send(chatId, `👷 <b>${esc(stand(t.standLabel))}</b>: назначены ` + t.crew.map(m => `${esc(m.workerName)} (${m.etaMinutes} мин)`).join(', '));
        chat.watch.delete(taskId);
      }
    }

    const host = this.#host(chat);
    const risks = host?.engine?.slaRisks ? host.engine.slaRisks() : [];
    const riskByTask = new Map(risks.map(r => [r.taskId, r]));

    for (const t of active) {
      // Предупреждение о риске срыва SLA до наступления факта срыва (за 3–5 минут до 15-минутного лимита)
      const r = riskByTask.get(t.id);
      const slaLimitMin = t.slaLimitMinutes ?? 15;
      const elapsedMin = t.createdAtSimSec != null ? (s.simClockSec - t.createdAtSimSec) / 60 : 0;
      const transitMin = t.status === 'DISPATCHED' ? (t.maxEtaMinutes || 0) : 0;
      const slaRemainingMin = slaLimitMin - elapsedMin - transitMin;
      const isSlaWarning = (r && r.lateMin > 0) || (slaRemainingMin <= 5 && slaRemainingMin > 0 && t.arrivedCount < Math.max(1, t.crew?.length || 1));

      if (isSlaWarning && !t.emergencyHold && !t.partHold && !(seen.lateRisk ??= new Set()).has(t.id) && !seen.late.has(t.id)) {
        seen.lateRisk.add(t.id);
        const lateInfo = (r && r.lateMin > 0)
          ? `\nРасчётное опоздание: ~${r.lateMin >= 1 ? `${Math.round(r.lateMin * 10) / 10} мин` : `${Math.round(r.lateMin * 60)} с`}.`
          : `\nДо норматива ${slaLimitMin} мин осталось: ~${Math.max(0.5, Math.round(slaRemainingMin * 10) / 10)} мин.`;
        const altInfo = (r && r.alternativeWorkerName)
          ? `\n💡 Альтернатива: ${esc(r.alternativeWorkerName)} (запас ${r.alternativeMarginMin} мин).`
          : '';
        await this.#send(chatId, `⚠️ <b>Риск срыва норматива SLA</b> · стоянка <b>${esc(stand(t.standLabel))}</b>\n` +
          `${t.crew?.length ? `Бригада в пути (${t.crew.map(m => esc(m.workerName)).join(', ')})` : 'Исполнитель ещё не назначен'}.${lateInfo}${altInfo}`,
          { reply_markup: { inline_keyboard: [[{ text: 'Открыть вызов', callback_data: `t:${t.id}` }]] } });
      }
      // Нужно решение MCC: система предлагает отложить по MEL, без решения — устранят
      if (t.mcc?.phase === 'PENDING' && !(seen.mcc ??= new Set()).has(t.id)) {
        seen.mcc.add(t.id);
        await this.#send(chatId, this.#mccText(t, s), { reply_markup: { inline_keyboard: this.#mccButtons(t) } });
      }
      if (t.escalation && !seen.esc.has(t.id)) {
        seen.esc.add(t.id);
        const e = t.escalation;
        const why = e.reason === 'SLA_BREACH' ? `лучший ETA ${e.bestEtaMinutes} мин — на ${e.minutesOver} мин дольше регламента`
          : e.reason === 'NO_QUALIFIED_FREE' ? `все допущенные заняты (${e.busyQualified})` : 'нет допущенных сотрудников';
        await this.#send(chatId, `⚠️ <b>Эскалация</b> · стоянка <b>${esc(stand(t.standLabel))}</b>\n${why}. Нужно ваше решение.`,
          { reply_markup: { inline_keyboard: [[{ text: 'Открыть вызов', callback_data: `t:${t.id}` }]] } });
      }
      const age = t.createdAtSimSec != null ? s.simClockSec - t.createdAtSimSec : 0;
      if (age > 15 * 60 && !t.emergencyHold && !t.partHold && t.arrivedCount < Math.max(1, t.crew.length) && !seen.late.has(t.id)) {
        seen.late.add(t.id);
        await this.#send(chatId, `⏰ <b>Норматив 15 минут сорван</b> · стоянка <b>${esc(stand(t.standLabel))}</b> — бригада ещё не у борта.`,
          { reply_markup: { inline_keyboard: [[{ text: 'Открыть вызов', callback_data: `t:${t.id}` }]] } });
      }
    }

    for (const n of s.notifications) {
      const key = n.id + n.status;
      if (seen.notes.has(key)) continue;
      seen.notes.add(key);
      if (n.status === 'DECLINED' && !(n.closeReason || '').startsWith('нет ответа на тревогу')) {
        await this.#send(chatId, `↩️ ${esc(n.workerName)} отказался от вызова на <b>${esc(stand(n.standLabel))}</b>${n.closeReason ? `: ${esc(n.closeReason)}` : ''}. Система ищет замену.`, { disable_notification: true });
      }
    }

    const queued = active.filter(t => t.status === 'QUEUED');
    if (queued.length >= 2) {
      if (seen.queueAt == null) seen.queueAt = s.simClockSec;
      else if (s.simClockSec - seen.queueAt > 120 && !seen.queueWarned) {
        seen.queueWarned = true;
        await this.#send(chatId, `🧱 <b>Очередь растёт:</b> ${queued.length} вызова ждут свободных специалистов. Посмотрите «${BTN.shift}».`);
      }
    } else { seen.queueAt = null; seen.queueWarned = false; }
  }

  #mccText(t, s) {
    const sec = s.regulation?.mccDecisionSec;
    return `🛠 <b>Нужно решение MCC</b> · стоянка <b>${esc(stand(t.standLabel))}</b>\n` +
      `${esc(t.defectLabel || t.categoryLabel)} · ${esc(String(t.aircraftType).split(' (')[0])}${t.tailNumber ? ` · ${esc(t.tailNumber)}` : ''}\n` +
      `Предложение: <b>отложить по MEL${t.mel ? `, кат. ${t.mel}` : ''}</b>. ${esc(t.mcc?.proposal?.reason ?? '')}\n` +
      (t.mel === 'A' ? 'Категория A: срок по пункту MEL — отложить можно в кабинете начальника смены.\n' : '') +
      (sec ? `Нет решения за ${sec} с — дефект устраняют.` : '');
  }

  #mccButtons(t) {
    const id = t.id;
    return [
      [...(t.mel && t.mel !== 'A' ? [{ text: '🗂 Отложить по MEL', callback_data: `mc:DEFER:${id}` }] : []), { text: '🔧 Устранить', callback_data: `mc:RECTIFY:${id}` }],
      [{ text: '🔴 AOG', callback_data: `mc:AOG:${id}` }, { text: '✅ Не подтвердился', callback_data: `mc:NO_FAULT:${id}` }]
    ];
  }

  #summary(chat) {
    const s = this.#host(chat).engine.getState();
    const active = s.tasks.filter(t => t.status === 'DISPATCHED' || t.status === 'WORKING');
    const queued = s.tasks.filter(t => t.status === 'QUEUED');
    const aog = s.tasks.filter(t => t.status !== 'COMPLETED' && t.priority === 'AOG');
    const mccPending = s.tasks.filter(t => t.status !== 'COMPLETED' && t.mcc?.phase === 'PENDING');
    const within = s.dispatchStats.length ? Math.round(100 * s.dispatchStats.filter(x => x.within15).length / s.dispatchStats.length) : null;
    const free = { B1: 0, B2: 0, A: 0 };
    for (const w of s.workers) if (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING') free[w.categoryCode]++;
    const weather = { CLEAR: 'ясно', RAIN: 'дождь', BLIZZARD: 'метель', ICE: 'гололёд', FOG: 'туман' }[s.weatherMode] || s.weatherMode;
    const dayPart = s.dayPart === 'NIGHT' ? 'ночь' : 'день';
    return this.#send(chat.chatId,
      `📊 <b>Смена · ${clock(s.simClockSec)}</b>${s.isPaused ? ' · ⏸ пауза' : ''}\n` +
      (s.emergency ? `🚨 <b>ЧС: ${esc(s.emergency.label)}</b> · в укрытии ${s.emergency.roll.filter(r => r.state === 'SHELTERED').length} из ${s.emergency.roll.length}, вызовов на паузе ${s.emergency.heldTasks ?? 0}\n` : '') +
      (mccPending.length || s.deferredDefects?.length ? `🛠 Ждут решения MCC: <b>${mccPending.length}</b> · отложено по MEL: <b>${s.deferredDefects?.length ?? 0}</b>\n` : '') +
      `🌤 Погода: ${weather} · ${dayPart}${s.activeScenarioName ? ` · сценарий «${esc(s.activeScenarioName)}»` : ''}\n\n` +
      `🔵 В работе: <b>${active.length}</b>\n🟡 В очереди: <b>${queued.length}</b>\n🔴 AOG: <b>${aog.length}</b>\n` +
      `⏱ Успеваем за 15 мин: <b>${within == null ? '—' : `${within}%`}</b> (${s.dispatchStats.length} назначений)\n\n` +
      `👷 Свободны: ${CATEGORY_PLURAL.B1} <b>${free.B1}</b>, ${CATEGORY_PLURAL.B2} <b>${free.B2}</b>, ${CATEGORY_PLURAL.A} <b>${free.A}</b> из ${s.workers.length}`,
      { reply_markup: LEAD_KEYBOARD });
  }

  #leadText(chat, text) {
    const { chatId } = chat;
    if (text === BTN.summary || text === '/summary') return this.#enqueue(chatId, () => this.#summary(chat));
    if (text === BTN.calls || text === '/calls') return this.#enqueue(chatId, () => this.#callsList(chat));
    if (text === BTN.shift || text === '/shift') return this.#enqueue(chatId, () => this.#shiftInfo(chat));
    if (text === BTN.newCall || text === '/new') return this.#enqueue(chatId, () => this.#standPicker(chat));
    if (text === BTN.weather || text === '/weather') return this.#enqueue(chatId, () => this.#weatherPicker(chat));
    if (text === BTN.scenarios || text === '/scenarios') {
      return this.#enqueue(chatId, () => this.#send(chatId, '🎬 <b>Сценарии проверки</b> — запускаются на всей смене, видно в диспетчерской и у инженеров:', {
        reply_markup: { inline_keyboard: Object.entries(this.lib.SCENARIO_NAMES).map(([id, name]) => [{ text: name, callback_data: `sc:${id}` }]) }
      }));
    }
    if (text === BTN.emergency || text === '/emergency') return this.#enqueue(chatId, () => this.#emergencyMenu(chat));
    if (text === BTN.pause || text === '/pause') {
      return this.#enqueue(chatId, () => {
        const paused = this.#host(chat).engine.getState().isPaused;
        const err = this.#host(chat).execute(this.#who(chat), { type: 'SET_PAUSED', paused: !paused });
        return this.#send(chatId, err ? 'Не получилось.' : paused ? '▶️ Время смены идёт.' : '⏸ Смена на паузе. Ещё раз «⏯ Пауза» — продолжить.');
      });
    }
    return this.#enqueue(chatId, () => this.#send(chatId, 'Кнопки внизу 👇', { reply_markup: LEAD_KEYBOARD }));
  }

  /** ЧС у начальника смены: идёт — перекличка и отбой; нет — объявить в один нажим */
  #emergencyMenu(chat) {
    const s = this.#host(chat).engine.getState();
    const e = s.emergency;
    if (e) {
      const sheltered = e.roll.filter(r => r.state === 'SHELTERED');
      const left = e.roll.filter(r => r.state !== 'SHELTERED');
      return this.#send(chat.chatId,
        `🚨 <b>ЧС: ${esc(e.label)}</b>${e.reason ? ` · ${esc(e.reason)}` : ''}\n` +
        `С ${clock(e.declaredSimSec)}, идёт ${minSec(s.simClockSec - e.declaredSimSec)}. Вызовов на паузе: ${e.heldTasks ?? 0}\n` +
        `🛡 В укрытии <b>${sheltered.length}</b> из ${e.roll.length}` +
        (left.length ? `\n⏳ Ещё идут: ${left.slice(0, 15).map(r => `${esc(r.workerName)}${r.phone && r.ackSimSec == null ? ' (нет ответа)' : ''}`).join(', ')}${left.length > 15 ? '…' : ''}` : ''),
        { reply_markup: { inline_keyboard: [[{ text: '🛡 Отбой ЧС', callback_data: 'em:off' }]] } });
    }
    const zones = s.airfieldMode === 'SVO' ? [['ALL', 'весь аэродром'], ['NORTH', 'север'], ['SOUTH', 'юг']] : [['ALL', 'весь аэродром']];
    return this.#send(chat.chatId, '🚨 <b>Объявить ЧС</b> — люди из зоны получат тревогу с маршрутом до укрытия, вызовы в зоне встанут на паузу. Пожар или предмет у стоянки — правой кнопкой по карте в диспетчерской.', {
      reply_markup: { inline_keyboard: [
        ...zones.map(([z, name]) => [{ text: `✈️ Воздушная опасность · ${name}`, callback_data: `em:AIR:${z}` }]),
        [{ text: '⛈ Гроза, шквал · весь аэродром', callback_data: 'em:STORM:ALL' }]
      ] }
    });
  }

  #callsList(chat) {
    const s = this.#host(chat).engine.getState();
    const active = s.tasks.filter(t => t.status !== 'COMPLETED')
      .sort((a, b) => (a.priority === 'AOG' ? 0 : a.priority === 'URGENT' ? 1 : 2) - (b.priority === 'AOG' ? 0 : b.priority === 'URGENT' ? 1 : 2));
    if (!active.length) {
      return this.#send(chat.chatId, '✅ Активных вызовов нет.', { reply_markup: { inline_keyboard: [[{ text: '➕ Новый вызов', callback_data: 'new' }]] } });
    }
    const statusWord = { QUEUED: '🟡 ждёт', DISPATCHED: '🔵 в пути', WORKING: '🟣 работы' };
    return this.#send(chat.chatId, `🚨 <b>Активные вызовы · ${active.length}</b>\nНажмите, чтобы открыть:`, {
      reply_markup: { inline_keyboard: active.slice(0, 20).map(t => [{
        text: `${t.priority === 'AOG' ? '🔴 ' : ''}${stand(t.standLabel)} · ${(t.defectLabel || t.categoryLabel).slice(0, 28)} · ${statusWord[t.status] || t.status}`,
        callback_data: `t:${t.id}`
      }]) }
    });
  }

  #renderArrivalTimeline(t, s) {
    if (!t.crew.length && !t.partPlan) return '';
    const nowSec = s.simClockSec;
    const lines = [];

    const makeBar = (ratio, width = 10) => {
      const clamped = Math.max(0, Math.min(1, ratio));
      const filled = Math.round(clamped * width);
      return '█'.repeat(filled) + '░'.repeat(width - filled);
    };

    for (const m of t.crew) {
      const shortName = (m.workerName.split(' ')[0] || m.workerName).padEnd(8).slice(0, 8);
      if (m.hasArrived) {
        lines.push(`${shortName} [${makeBar(1)}] На месте`);
      } else {
        const n = s.notifications.find(x => x.taskId === t.id && x.workerId === m.workerId && (x.status === 'SENT' || x.status === 'ACCEPTED'));
        // Пока вызов не принят, инженер не выехал — полоса пустая
        if (n?.status === 'SENT') {
          lines.push(`${shortName} [${makeBar(0)}] ждёт ответа`);
          continue;
        }
        const totalSec = Math.max(1, (m.etaMinutes || 1) * 60);
        const elapsed = n?.respondedAtSimSec != null ? Math.max(0, nowSec - n.respondedAtSimSec) : 0;
        const ratio = Math.min(0.95, elapsed / totalSec);
        const remMin = Math.max(0.1, (totalSec - elapsed) / 60);
        lines.push(`${shortName} [${makeBar(ratio)}] ~${remMin.toFixed(1)}м`);
      }
    }

    if (t.partPlan && t.partPlan.mode !== 'NONE') {
      const p = t.partPlan;
      if (p.mode === 'COURIER') {
        const label = 'Шаттл   ';
        if (p.delivered) {
          lines.push(`${label} [${makeBar(1)}] Доставлена`);
        } else {
          const totalSec = Math.max(1, (p.partEtaMin || 1) * 60);
          const elapsed = p.plannedAtSimSec != null ? Math.max(0, nowSec - p.plannedAtSimSec) : 0;
          const ratio = Math.min(0.95, elapsed / totalSec);
          const remMin = Math.max(0.1, (totalSec - elapsed) / 60);
          lines.push(`${label} [${makeBar(ratio)}] ~${remMin.toFixed(1)}м`);
        }
      } else if (p.mode === 'VIA_STORE') {
        const label = 'ЗИП(скл)';
        if (p.delivered) {
          lines.push(`${label} [${makeBar(1)}] Получена`);
        } else {
          const carrier = t.crew.find(m => m.workerId === p.carrierWorkerId);
          const totalSec = Math.max(1, (carrier?.etaMinutes || p.partEtaMin || 1) * 60);
          const elapsed = p.plannedAtSimSec != null ? Math.max(0, nowSec - p.plannedAtSimSec) : 0;
          const ratio = Math.min(0.95, elapsed / totalSec);
          const remMin = Math.max(0.1, (totalSec - elapsed) / 60);
          lines.push(`${label} [${makeBar(ratio)}] ~${remMin.toFixed(1)}м`);
        }
      }
    }

    if (!lines.length) return '';
    return `<pre>\n${lines.join('\n')}\n</pre>`;
  }

  #taskCard(t, s) {
    const crew = t.crew.length
      ? t.crew.map(m => {
        const w = s.workers.find(x => x.id === m.workerId);
        const n = s.notifications.find(x => x.taskId === t.id && x.workerId === m.workerId && (x.status === 'SENT' || x.status === 'ACCEPTED'));
        const st = m.hasArrived ? '🟣 у борта' : n?.status === 'SENT' ? '🟡 ждём ответа' : w?.status === 'IN_TRANSIT' || w?.status === 'BOARDING_VEHICLE' ? '🔵 в пути' : '•';
        return `${st} ${esc(m.workerName)} · ${m.categoryCode} · ${m.etaMinutes} мин`;
      }).join('\n')
      : `🟡 Бригада не назначена${t.waitingReason ? `: ${esc(t.waitingReason)}` : ''}`;
    const age = t.createdAtSimSec != null ? s.simClockSec - t.createdAtSimSec : null;

    let partInfo = '';
    if (t.partPlan && t.partPlan.mode !== 'NONE') {
      const p = t.partPlan;
      const statusStr = p.delivered ? '✅ доставлена' : p.mode === 'COURIER' ? `🚚 шаттл (${esc(p.courierLabel || 'ЗИП')}) · ~${p.partEtaMin} мин` : `🏃 через склад ЗИП (${esc(p.storeLabel || '')})`;
      partInfo = `📦 Деталь: ${esc(t.part?.name || p.partName)} [${statusStr}]\n`;
    } else if (t.part) {
      partInfo = `📦 Деталь: ${esc(t.part.name)}\n`;
    }

    const tui = this.#renderArrivalTimeline(t, s);

    return `<b>Стоянка ${esc(stand(t.standLabel))}</b> · ${PRIORITY_TEXT[t.priority] || t.priority}\n` +
      `${esc(t.defectLabel || t.categoryLabel)}\n✈️ ${esc(String(t.aircraftType).split(' (')[0])}\n` +
      (age != null ? `⏱ С момента вызова: ${minSec(age)}${age > 900 ? ' — <b>норматив сорван</b>' : ''}\n` : '') +
      partInfo +
      (t.escalation ? `⚠️ Эскалация: нужна ваша реакция\n` : '') +
      `\n<b>Бригада</b>\n${crew}` +
      (tui ? `\n\n<b>📊 График прибытия</b>\n${tui}` : '');
  }

  #taskButtons(t) {
    const rows = [];
    const row = [];
    if (t.priority !== 'AOG') row.push({ text: '⬆️ Сделать AOG', callback_data: `ta:${t.id}` });
    row.push({ text: '✖ Отменить', callback_data: `tx:${t.id}` });
    rows.push(row);
    if (t.crew.length) rows.push([{ text: '🗺 Маршрут бригады', callback_data: `tr:${t.id}` }, { text: '🔄 Обновить', callback_data: `t:${t.id}` }]);
    else rows.push([{ text: '🔄 Обновить', callback_data: `t:${t.id}` }]);
    return { inline_keyboard: rows };
  }

  #shiftInfo(chat) {
    const s = this.#host(chat).engine.getState();
    const by = {};
    for (const c of ['B1', 'B2', 'A']) by[c] = { free: 0, busy: 0 };
    for (const w of s.workers) by[w.categoryCode][w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING' ? 'free' : 'busy']++;
    const busy = s.workers.filter(w => w.currentTaskId).slice(0, 12).map(w => {
      const t = s.tasks.find(x => x.id === w.currentTaskId);
      return `${STATUS_TEXT[w.status]?.slice(0, 2) || '•'} ${esc(w.name)} → ${esc(stand(t?.standLabel))}`;
    });
    const tg = [...this.chats.values()].filter(c => c.kind === 'WORKER' && c.room === chat.room).length;
    return this.#send(chat.chatId,
      `👷 <b>Смена · ${s.workers.length} чел.</b>\n` +
      ['B1', 'B2', 'A'].map(c => `${CATEGORY_PLURAL[c]}: свободны <b>${by[c].free}</b>, заняты ${by[c].busy}`).join('\n') +
      `\n📱 В боте: ${tg} чел.` +
      (busy.length ? `\n\n<b>На вызовах</b>\n${busy.join('\n')}` : ''));
  }

  #standPicker(chat, messageId) {
    const { chatId } = chat;
    const stands = this.#host(chat).engine.getStands();
    const rows = [];
    for (let i = 0; i < stands.length; i += 4) rows.push(stands.slice(i, i + 4).map(st => ({ text: st.label, callback_data: `ns:${st.id}` })));
    const text = '➕ <b>Новый вызов</b>\nШаг 1 из 3 — стоянка:';
    return messageId
      ? this.#edit(chatId, messageId, { text, markup: { inline_keyboard: rows } })
      : this.#send(chatId, text, { reply_markup: { inline_keyboard: rows } });
  }

  #systemPicker(chat, standId, messageId) {
    const { chatId } = chat;
    const st = this.#host(chat).engine.getStands().find(x => x.id === standId);
    if (!st) return;
    const systems = this.lib.FAULT_SYSTEMS || [];
    const SYS_ICONS = {
      POWERPLANT: '🚀',
      GEAR: '🛞',
      AIRFRAME: '🛠',
      ELECTRICAL: '⚡',
      AVIONICS: '📡',
      INSPECTION: '🔍'
    };
    const rows = systems.map(sys => [{
      text: `${SYS_ICONS[sys.id] || '✈️'} ${sys.name}`,
      callback_data: `nsys:${standId}:${sys.id}:0`
    }]);
    rows.push([{ text: '↩ Другая стоянка', callback_data: 'nb' }]);
    const text = `➕ <b>Новый вызов · стоянка ${esc(st.label)}</b> (${esc(String(st.aircraftType).split(' (')[0])})\nШаг 2 из 3 — система ВС:`;
    return messageId
      ? this.#edit(chatId, messageId, { text, markup: { inline_keyboard: rows } })
      : this.#send(chatId, text, { reply_markup: { inline_keyboard: rows } });
  }

  #faultPicker(chat, standId, sysId, page, messageId) {
    const { chatId } = chat;
    const st = this.#host(chat).engine.getStands().find(x => x.id === standId);
    if (!st) return;
    const sys = (this.lib.FAULT_SYSTEMS || []).find(s => s.id === sysId) || { name: sysId };
    const allFaults = this.lib.getFaultsBySystem
      ? this.lib.getFaultsBySystem(sysId, this.#host(chat).engine.getState().faultCatalog)
      : (this.lib.FAULT_CATALOG || []).filter(f => sys.chapters?.includes?.(f.ata));

    const PAGE_SIZE = 5;
    const totalPages = Math.max(1, Math.ceil(allFaults.length / PAGE_SIZE));
    const p = Math.max(0, Math.min(page, totalPages - 1));
    const pageFaults = allFaults.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);

    const rows = pageFaults.map(f => [{
      text: `${f.priority === 'ROUTINE' ? '⚪ ' : '🟠 '}${f.name}`,
      callback_data: `nflt:${standId}:${f.id}`
    }]);

    if (totalPages > 1) {
      const navRow = [];
      if (p > 0) navRow.push({ text: '◀️', callback_data: `nsys:${standId}:${sysId}:${p - 1}` });
      else navRow.push({ text: '·', callback_data: 'noop' });
      navRow.push({ text: `${p + 1} / ${totalPages}`, callback_data: 'noop' });
      if (p < totalPages - 1) navRow.push({ text: '▶️', callback_data: `nsys:${standId}:${sysId}:${p + 1}` });
      else navRow.push({ text: '·', callback_data: 'noop' });
      rows.push(navRow);
    }

    rows.push([
      { text: '↩ К системам', callback_data: `ns:${standId}` },
      { text: '↩ Стоянки', callback_data: 'nb' }
    ]);

    const text = `➕ <b>Новый вызов · стоянка ${esc(st.label)}</b>\n` +
      `Система: <b>${esc(sys.name)}</b>\n` +
      `Шаг 3 из 3 — неисправность (стр. ${p + 1} из ${totalPages}):`;

    return messageId
      ? this.#edit(chatId, messageId, { text, markup: { inline_keyboard: rows } })
      : this.#send(chatId, text, { reply_markup: { inline_keyboard: rows } });
  }

  #weatherPicker(chat, messageId) {
    const { chatId } = chat;
    const s = this.#host(chat).engine.getState();
    const curMode = s.weatherMode || 'CLEAR';
    const modes = this.lib.WEATHER_ORDER || ['CLEAR', 'RAIN', 'BLIZZARD', 'ICE', 'FOG'];
    const profiles = this.lib.WEATHER_PROFILES || {};
    const keyboard = modes.map(m => {
      const prof = profiles[m] || { label: m };
      const active = m === curMode;
      return [{
        text: `${active ? '🔘 ' : '⚪️ '}${prof.label}${active ? ' (текущая)' : ''}`,
        callback_data: `wth:${m}`
      }];
    });
    const curProf = profiles[curMode] || { label: curMode, effect: '' };
    const descLines = modes.map(m => {
      const p = profiles[m];
      return `• <b>${p?.label || m}</b>: ${esc(p?.effect || '')}`;
    }).join('\n');
    const text = `🌤 <b>Погода на перроне</b>\n` +
      `Текущий режим: <b>${esc(curProf.label)}</b> (${esc(curProf.effect)})\n\n` +
      `<b>Влияние метеоусловий:</b>\n${descLines}\n\n` +
      `<i>Нажмите, чтобы переключить погоду:</i>`;
    return messageId
      ? this.#edit(chatId, messageId, { text, markup: { inline_keyboard: keyboard } })
      : this.#send(chatId, text, { reply_markup: { inline_keyboard: keyboard } });
  }

  async #leadCallback(chat, cq, data, answer) {
    const { chatId } = chat;
    const mid = cq.message?.message_id;
    const s = this.#host(chat).engine.getState();
    const who = this.#who(chat);
    const sep = data.indexOf(':');
    const op = sep < 0 ? data : data.slice(0, sep);
    const arg = sep < 0 ? '' : data.slice(sep + 1);

    if (op === 'noop') return answer();
    if (op === 'mc') {
      const i = arg.indexOf(':');
      const decision = arg.slice(0, i);
      const taskId = arg.slice(i + 1);
      const err = this.#host(chat).execute(who, { type: 'MCC_DECISION', taskId, decision });
      if (err) return answer(MCC_ERROR[err] ?? 'Не получилось', true);
      if (mid) await this.api.call('editMessageReplyMarkup', { chat_id: chatId, message_id: mid, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      return answer(`Решение MCC: ${MCC_DECISION_TEXT[decision] ?? decision}`);
    }
    if (op === 'em') {
      const [kind, zone] = arg.split(':');
      if (kind === 'roll') { await answer(); return this.#enqueue(chatId, () => this.#emergencyMenu(chat)); }
      const err = kind === 'off'
        ? this.#host(chat).execute(who, { type: 'CLEAR_EMERGENCY' })
        : this.#host(chat).execute(who, { type: 'DECLARE_EMERGENCY', kind, zone: { kind: zone }, reason: kind === 'AIR' ? 'Сигнал «Воздушная тревога»' : 'Гроза над аэродромом' });
      if (err) return answer(err === 'emergency_active' ? 'ЧС уже объявлена' : err === 'no_emergency' ? 'ЧС уже снята' : 'Не получилось', true);
      if (mid) await this.api.call('editMessageReplyMarkup', { chat_id: chatId, message_id: mid, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      return answer(kind === 'off' ? '🛡 Отбой ЧС' : '🚨 ЧС объявлена');
    }
    if (op === 'new') { await answer(); return this.#enqueue(chatId, () => this.#standPicker(chat)); }
    if (op === 'ns') {
      const st = this.#host(chat).engine.getStands().find(x => x.id === arg);
      if (!st) return answer('Нет такой стоянки', true);
      await answer();
      if (this.lib.FAULT_SYSTEMS && this.lib.FAULT_SYSTEMS.length > 0) {
        return this.#systemPicker(chat, st.id, mid);
      }
      return this.#edit(chatId, mid, {
        text: `➕ <b>Новый вызов · стоянка ${esc(st.label)}</b> (${esc(String(st.aircraftType).split(' (')[0])})\nШаг 2 из 2 — неисправность:`,
        markup: { inline_keyboard: [
          ...this.lib.DEFECT_TYPES.map(d => [{ text: `${this.lib.isAogDefect?.(d.id) ? '🔴 ' : ''}${d.name}`, callback_data: `nd:${st.id}|${d.id}` }]),
          [{ text: '↩ Другая стоянка', callback_data: 'nb' }]
        ] }
      });
    }
    if (op === 'nsys') {
      const [standId, sysId, pageStr] = arg.split(':');
      const page = parseInt(pageStr || '0', 10) || 0;
      await answer();
      return this.#faultPicker(chat, standId, sysId, page, mid);
    }
    if (op === 'nflt') {
      const [standId, faultId] = arg.split(':');
      const st = this.#host(chat).engine.getStands().find(x => x.id === standId);
      const task = st && this.lib.buildCallTask({ id: `TG-${this.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`, stand: st, faultId, catalog: s.faultCatalog, regulation: s.regulation });
      if (!task) return answer('Не получилось собрать вызов', true);
      const err = this.#host(chat).execute(who, { type: 'CREATE_CALL', task });
      if (err) return answer(`Вызов не создан: ${err}`, true);
      chat.watch.set(task.id, { reported: false });
      chat.leadSeen?.tasks.add(task.id);
      await answer('✅ Вызов создан');
      return this.#edit(chatId, mid, { text: `✅ <b>Вызов создан</b> · стоянка ${esc(st.label)}\n${esc(task.defectLabel)} · ${PRIORITY_TEXT[task.priority]}\nСистема подбирает бригаду — сообщу, кого назначила.` });
    }
    if (op === 'wth') {
      const mode = arg;
      const err = this.#host(chat).execute(who, { type: 'SET_WEATHER', mode });
      if (err) return answer('Не получилось изменить погоду', true);
      const prof = this.lib.WEATHER_PROFILES?.[mode];
      await answer(`🌤 Погода: ${prof?.label || mode}`);
      return this.#weatherPicker(chat, mid);
    }
    if (op === 'nb') { await answer(); return this.#standPicker(chat, mid); }
    if (op === 'nd') {
      const [standId, defectId] = arg.split('|');
      const st = this.#host(chat).engine.getStands().find(x => x.id === standId);
      const task = st && this.lib.buildCallTask({ id: `TG-${this.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`, stand: st, defectId, catalog: s.faultCatalog, regulation: s.regulation });
      if (!task) return answer('Не получилось собрать вызов', true);
      const err = this.#host(chat).execute(who, { type: 'CREATE_CALL', task });
      if (err) return answer(`Вызов не создан: ${err}`, true);
      chat.watch.set(task.id, { reported: false });
      chat.leadSeen?.tasks.add(task.id);
      await answer('✅ Вызов создан');
      return this.#edit(chatId, mid, { text: `✅ <b>Вызов создан</b> · стоянка ${esc(st.label)}\n${esc(task.defectLabel)} · ${PRIORITY_TEXT[task.priority]}\nСистема подбирает бригаду — сообщу, кого назначила.` });
    }
    if (op === 'sc') {
      const err = this.#host(chat).execute(who, { type: 'RUN_SCENARIO', scenarioId: arg });
      await answer(err ? 'Не запустился' : `▶️ ${this.lib.SCENARIO_NAMES[arg] || arg}`);
      if (!err) return this.#send(chatId, `🎬 Запущен сценарий «${esc(this.lib.SCENARIO_NAMES[arg] || arg)}». Новые вызовы и тревоги придут сюда.`);
      return;
    }
    if (op === 't') {
      const t = s.tasks.find(x => x.id === arg);
      if (!t || t.status === 'COMPLETED') { await answer('Вызов уже закрыт'); return; }
      await answer();
      // Обновление — правкой того же сообщения, если это карточка вызова
      if (cq.message?.text?.startsWith('Стоянка')) return this.#edit(chatId, mid, { text: this.#taskCard(t, s), markup: this.#taskButtons(t) });
      return this.#send(chatId, this.#taskCard(t, s), { reply_markup: this.#taskButtons(t) });
    }
    if (op === 'ta') {
      const err = this.#host(chat).execute(who, { type: 'PROMOTE_AOG', taskId: arg });
      await answer(err ? 'Не получилось' : '🔴 Вызов переведён в AOG — система перехватит ближайших');
      const t = this.#host(chat).engine.getState().tasks.find(x => x.id === arg);
      if (t) return this.#edit(chatId, mid, { text: this.#taskCard(t, this.#host(chat).engine.getState()), markup: this.#taskButtons(t) });
      return;
    }
    if (op === 'tx') {
      await answer();
      return this.api.call('editMessageReplyMarkup', { chat_id: chatId, message_id: mid, reply_markup: { inline_keyboard: [[
        { text: '✖ Да, отменить вызов', callback_data: `tx!:${arg}` }, { text: '↩ Нет', callback_data: `t:${arg}` }
      ]] } }).catch(() => {});
    }
    if (op === 'tx!') {
      const err = this.#host(chat).execute(who, { type: 'CANCEL_CALL', taskId: arg });
      await answer(err ? 'Не получилось' : 'Вызов отменён');
      if (!err) return this.#edit(chatId, mid, { text: `${cq.message?.text ? esc(cq.message.text.split('\n')[0]) : 'Вызов'}\n\n✖ <b>Отменён</b>` });
      return;
    }
    if (op === 'tr') {
      const t = s.tasks.find(x => x.id === arg);
      const n = t && s.notifications.find(x => x.taskId === t.id && (x.status === 'ACCEPTED' || x.status === 'SENT'));
      if (!n) return answer('Маршрута пока нет', true);
      await answer();
      return this.#enqueue(chatId, () => this.#sendRoutePhoto(chatId, n,
        `🗺 <b>${esc(n.workerName)}</b> → стоянка <b>${esc(stand(n.standLabel))}</b>\n${esc(n.vehicleLabel)} · ${Math.round(n.distanceMeters)} м · ${n.etaMinutes} мин`));
    }
    return answer();
  }
}

/** Описание и команды бота в Telegram — один раз при запуске */
export async function setupBotProfile(api) {
  await api.call('setMyCommands', { commands: [
    { command: 'start', description: 'Войти: ID сотрудника или QR-код' },
    { command: 'status', description: 'Мой статус' },
    { command: 'route', description: 'Маршрут текущего вызова' },
    { command: 'weather', description: 'Погода на перроне (начальник смены)' },
    { command: 'lead', description: 'Войти как начальник смены' },
    { command: 'help', description: 'Что умеет бот' },
    { command: 'logout', description: 'Выйти' }
  ] }).catch(() => {});
  await api.call('setMyShortDescription', { short_description: 'LineOps — вызовы ОТО на перроне: маршрут, «Принял», тревога AOG.' }).catch(() => {});
  await api.call('setMyDescription', { description:
    'Корпоративный бот LineOps: вызовы оперативного ТО воздушных судов на перроне.\n\n' +
    'Инженеру — вызов с картинкой маршрута, кнопки «Принял» / «Не могу», тревога AOG, статус и допуски.\n' +
    'Начальнику смены — сводка, вызовы, эскалации и новый вызов в три шага.\n\n' +
    'Войти: отсканируйте QR-код в карточке сотрудника или пришлите свой ID.'
  }).catch(() => {});
}
