/**
 * ============================================================================
 * КОРПОРАТИВНЫЙ БОТ LINEOPS В TELEGRAM
 * ----------------------------------------------------------------------------
 * Бот — ещё один клиент хоста смены (host.mjs): каждый привязанный чат
 * подключается как инженер или начальник смены и получает те же данные и
 * права, что приложение и диспетчерская. Команды идут через hub.execute —
 * с теми же проверками и журналом.
 *
 * Вход без пароля (тестовый стенд): ссылка t.me/<бот>?start=<ID сотрудника>
 * из QR-кода карточки, или ID / фамилия сообщением. Начальник смены —
 * /start lead.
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
 *     свободные по категориям, новый вызов в два нажатия, сценарии, пауза;
 *   — сам приходит: AOG, тревога без ответа, эскалации, срыв норматива,
 *     отказы инженеров, затор в очереди.
 * ============================================================================
 */
import { ROLES } from './host.mjs';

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
  scenarios: '🎬 Сценарии',
  pause: '⏯ Пауза'
};

const WORKER_KEYBOARD = {
  keyboard: [[BTN.status, BTN.route], [BTN.ratings, BTN.history], [BTN.help, BTN.logout]],
  resize_keyboard: true,
  is_persistent: true
};
const LEAD_KEYBOARD = {
  keyboard: [[BTN.summary, BTN.calls], [BTN.shift, BTN.newCall], [BTN.scenarios, BTN.pause], [BTN.help, BTN.logout]],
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
const PRIORITY_TEXT = { AOG: '🔴 AOG', URGENT: '🟠 срочный', ROUTINE: '⚪ плановый' };
const WITHDRAW_REASONS = ['поломка машины', 'другое срочное поручение', 'плохое самочувствие'];

/** Тревога AOG: повторы, пока инженер не ответил */
const ALARM_REPEAT_MS = 10_000;
const ALARM_MAX = 6;
/** Подпись вызова в пути обновляется не чаще */
const LIVE_EDIT_MS = 8_000;
/** Сводки начальнику: проверка состояния не чаще */
const LEAD_SCAN_MS = 1_000;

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
   *   hub: import('./host.mjs').ShiftHost,
   *   store: any,
   *   api: { call: (method: string, params?: any, files?: any) => Promise<any> },
   *   lib: { renderRouteSvg: Function, buildSvoScene: Function, buildCustomScene: Function, buildCallTask: Function, DEFECT_TYPES: any[], SCENARIO_NAMES: Record<string, string> },
   *   renderPng?: (svg: string) => Uint8Array | Promise<Uint8Array>,
   *   stickers?: { get: (key: string) => string | null },
   *   botUsername?: string,
   *   now?: () => number,
   *   log?: (...a: any[]) => void
   * }} deps
   */
  constructor({ hub, store, api, lib, renderPng, stickers, botUsername = 'lineops_bot', now = Date.now, log = (...a) => console.warn('[bot]', ...a) }) {
    this.hub = hub;
    this.store = store;
    this.api = api;
    this.lib = lib;
    this.renderPng = renderPng;
    this.stickers = stickers;
    this.botUsername = botUsername;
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

  /** Восстановить привязанные чаты после перезапуска */
  restore() {
    for (const l of this.store.tgLinks()) {
      if (l.kind === 'WORKER' && !this.hub.hasWorker(l.workerId)) continue;
      this.#attach(l.chatId, l.kind, l.workerId);
    }
  }

  stop() {
    for (const c of this.chats.values()) this.#detach(c);
    this.chats.clear();
  }

  #attach(chatId, kind, workerId = null) {
    const prev = this.chats.get(chatId);
    if (prev) this.#detach(prev);
    const chat = {
      chatId, kind, workerId,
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
    this.hub.addClient(client);
    return chat;
  }

  #detach(chat) {
    this.#stopAlarm(chat);
    if (chat.leadTimer) clearTimeout(chat.leadTimer);
    this.hub.removeClient(chat.client);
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
    const png = await this.#routePng(n);
    if (!png) return this.#send(chatId, caption, { reply_markup: markup });
    const msg = await this.api.call('sendPhoto', params, { photo: { data: png, filename: `route-${stand(n.standLabel)}.png`, type: 'image/png' } });
    const sizes = msg?.photo;
    if (sizes?.length) this.photoIds.set(n.id, sizes[sizes.length - 1].file_id);
    return msg;
  }

  async #routePng(n) {
    if (!this.renderPng || !n.waypoints || n.waypoints.length < 2) return null;
    const state = this.hub.engine.getState();
    const task = state.tasks.find(t => t.id === n.taskId);
    const scene = state.airfieldMode === 'CUSTOM'
      ? this.lib.buildCustomScene(state.customElements || [], state.customConnections || [])
      : this.lib.buildSvoScene();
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
      `Чтобы войти, <b>отсканируйте QR-код</b> в карточке сотрудника в диспетчерской или пришлите свой <b>ID</b> (например <code>w-b1-01</code>) или фамилию.\n\n` +
      `Начальник смены — /lead`,
      { reply_markup: { remove_keyboard: true } }));
  }

  async #login(chatId, raw, from) {
    const q = raw.trim();
    if (/^(lead|chief|начальник( смены)?)$/i.test(q)) {
      const title = [from?.first_name, from?.last_name].filter(Boolean).join(' ') || 'начальник смены';
      this.store.tgLink(chatId, 'LEAD', null, title, this.now());
      this.store.addEvent(this.now(), `tg:${chatId}`, 'tg_login', { kind: 'LEAD' });
      const chat = this.#attach(chatId, 'LEAD');
      return this.#greet(chat);
    }
    const workers = this.hub.engine.getState().workers;
    const byId = workers.find(w => w.id.toLowerCase() === q.toLowerCase());
    let found = byId ? [byId] : [];
    if (!byId) {
      const nq = norm(q);
      if (nq.length >= 3) {
        found = workers.filter(w => norm(w.name) === nq || norm(w.name).startsWith(nq) || norm(w.name).split(' ')[0] === nq.split(' ')[0]);
        // Фамилия с инициалами сужает выбор
        const exact = found.filter(w => norm(w.name).startsWith(nq));
        if (exact.length) found = exact;
      }
    }
    if (found.length === 1) return this.#bindWorker(chatId, found[0]);
    if (found.length > 1) {
      return this.#enqueue(chatId, () => this.#send(chatId, 'Нашлось несколько сотрудников — кто вы?', {
        reply_markup: { inline_keyboard: found.slice(0, 10).map(w => [{ text: `${w.name} · ${CATEGORY_WORD[w.categoryCode]}`, callback_data: `me:${w.id}` }]) }
      }));
    }
    return this.#enqueue(chatId, () => this.#send(chatId,
      `Не нашёл сотрудника «${esc(q)}». Проверьте ID в карточке сотрудника (например <code>w-b1-01</code>) или отсканируйте QR-код.`));
  }

  #bindWorker(chatId, w) {
    this.store.tgLink(chatId, 'WORKER', w.id, w.name, this.now());
    this.store.addEvent(this.now(), `tg:${chatId}`, 'tg_login', { kind: 'WORKER', workerId: w.id });
    // Тот же сотрудник в другом чате — отвязать: вызовы приходят в один телефон
    for (const [id, c] of this.chats) {
      if (id !== chatId && c.kind === 'WORKER' && c.workerId === w.id) {
        this.#detach(c);
        this.chats.delete(id);
        this.store.tgUnlink(id);
        this.#enqueue(id, () => this.#send(id, 'Вход под этим сотрудником выполнен с другого телефона. Здесь вызовы больше не приходят.', { reply_markup: { remove_keyboard: true } }));
      }
    }
    const chat = this.#attach(chatId, 'WORKER', w.id);
    return this.#greet(chat);
  }

  #greet(chat) {
    const { chatId } = chat;
    if (chat.kind === 'LEAD') {
      return this.#enqueue(chatId, async () => {
        await this.#sticker(chatId, 'hello');
        await this.#send(chatId,
          `Вы вошли как <b>начальник смены</b>.\n\n` +
          `Сюда сами приходят: AOG, тревога без ответа, эскалации, срыв норматива 15 минут, отказы инженеров.\n` +
          `Кнопки внизу — сводка, вызовы, смена, новый вызов, сценарии.`,
          { reply_markup: LEAD_KEYBOARD });
        await this.#summary(chat);
      });
    }
    const w = this.#me(chat);
    return this.#enqueue(chatId, async () => {
      await this.#sticker(chatId, 'hello');
      await this.#send(chatId,
        `Вы вошли как <b>${esc(w?.name || chat.workerId)}</b> · ${CATEGORY_WORD[w?.categoryCode] || ''}\n` +
        `ID: <code>${esc(chat.workerId)}</code>\n\n` +
        `Вызовы будут приходить сюда: маршрут картинкой и кнопки <b>«Принял»</b> / <b>«Не могу»</b>. ` +
        `На AOG бот подаёт тревогу, пока вы не ответите.`,
        { reply_markup: WORKER_KEYBOARD });
    });
  }

  #help(chatId, chat) {
    if (chat?.kind === 'LEAD') {
      return this.#send(chatId,
        `<b>Начальник смены</b>\n` +
        `${BTN.summary} — что происходит на смене\n${BTN.calls} — активные вызовы, AOG, отмена, маршрут\n` +
        `${BTN.shift} — кто свободен по категориям\n${BTN.newCall} — стоянка и неисправность, бригаду подберёт система\n` +
        `${BTN.scenarios} — готовые ситуации для проверки\n${BTN.pause} — остановить или продолжить время смены\n\n/logout — выйти`,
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
    if (chat) { this.#detach(chat); this.chats.delete(chatId); }
    this.store.tgUnlink(chatId);
    return this.#enqueue(chatId, () => this.#send(chatId, 'Вы вышли. Чтобы войти снова — пришлите ID или отсканируйте QR-код.', { reply_markup: { remove_keyboard: true } }));
  }

  async #onCallback(cq) {
    const chatId = cq.message?.chat?.id;
    const data = String(cq.data || '');
    const answer = (text, alert = false) => this.api.call('answerCallbackQuery', { callback_query_id: cq.id, text, show_alert: alert }).catch(() => {});
    if (!chatId) return answer();

    if (data.startsWith('me:')) {
      const w = this.hub.engine.getState().workers.find(x => x.id === data.slice(3));
      await answer();
      return w ? this.#bindWorker(chatId, w) : this.#send(chatId, 'Этого сотрудника уже нет в смене.');
    }
    const chat = this.chats.get(chatId);
    if (!chat) return answer('Сначала войдите: пришлите ID', true);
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
    return chat.view?.workers?.[0] || this.hub.engine.getState().workers.find(w => w.id === chat.workerId) || null;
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
    const mine = v.notifications;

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
      if (me?.status === 'WORKING_ON_SITE' && card.stage !== 'ONSITE') {
        card.stage = 'ONSITE';
        await this.#edit(chatId, card.messageId, { caption: this.#caption(n, me, task, v.simClockSec, '🛠 На месте. Идут работы на борту.') });
        await this.#sticker(chatId, 'work');
        await this.#send(chatId, `🛠 Вы у борта, стоянка <b>${esc(stand(n.standLabel))}</b>. Работы начаты — по окончании бот сообщит.`);
        return;
      }
      if (!task && card.stage !== 'DONE') {
        // Задачи больше нет среди активных — работы закончены
        card.stage = 'DONE';
        await this.#edit(chatId, card.messageId, { caption: this.#caption(n, me, null, v.simClockSec, '✅ Работы завершены') });
        await this.#sticker(chatId, 'done');
        await this.#send(chatId, `✅ Работы на стоянке <b>${esc(stand(n.standLabel))}</b> завершены. Спасибо!\nВозвращайтесь на базу — следующий вызов придёт сюда.`);
        chat.card = null;
        return;
      }
      if (card.stage === 'GO' && this.now() - card.editedAt >= LIVE_EDIT_MS) {
        card.editedAt = this.now();
        await this.#edit(chatId, card.messageId, { caption: this.#caption(n, me, task, v.simClockSec), markup: this.#goKeyboard(n, me) });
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
    const markup = n.status === 'SENT' ? this.#replyKeyboard(n) : this.#goKeyboard(n, me);
    const msg = await this.#sendRoutePhoto(chatId, n, this.#caption(n, me, task, v.simClockSec), markup);
    chat.card = { notifId: n.id, taskId: n.taskId, messageId: msg?.message_id, stage: n.status === 'SENT' ? 'SENT' : 'GO', editedAt: this.now() };
    if (n.priority === 'AOG' && n.status === 'SENT') this.#startAlarm(chat, n);
  }

  #replyKeyboard(n) {
    return { inline_keyboard: [[{ text: '✅ Принял', callback_data: `a:${n.id}` }, { text: '❌ Не могу', callback_data: `d:${n.id}` }]] };
  }

  #goKeyboard(n, me) {
    const canWithdraw = me && (me.status === 'IN_TRANSIT' || me.status === 'BOARDING_VEHICLE');
    const row = [{ text: '🔄 Обновить', callback_data: `u:${n.id}` }];
    if (canWithdraw) row.push({ text: '🚫 Отказаться', callback_data: `w:${n.id}` });
    return { inline_keyboard: [row] };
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
    if (n.partNote) lines.push(`📦 ${esc(n.partNote)}`);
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
    if (op === 'a' || op === 'd') {
      const err = this.hub.execute(who, { type: 'RESPOND', notificationId: id, accept: op === 'a' });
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
      const err = this.hub.execute(who, { type: 'WITHDRAW', notificationId: id, reason });
      return answer(err ? 'Отказаться можно только в пути' : 'Отказ принят — ваше место займёт ближайший свободный', !!err);
    }
    if (op === 'u') {
      await answer('Обновлено');
      const v = chat.view;
      const n = v?.notifications.find(x => x.id === id);
      if (!n || !chat.card || chat.card.notifId !== id) return;
      const task = v.tasks.find(t => t.id === n.taskId);
      chat.card.editedAt = this.now();
      return this.#edit(chat.chatId, chat.card.messageId, { caption: this.#caption(n, v.workers[0], task, v.simClockSec), markup: n.status === 'SENT' ? this.#replyKeyboard(n) : this.#goKeyboard(n, v.workers[0]) });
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
        const state = this.hub.engine.getState();
        const task = me.currentTaskId ? state.tasks.find(t => t.id === me.currentTaskId) : null;
        return this.#send(chatId,
          `<b>${esc(me.name)}</b> · ${CATEGORY_WORD[me.categoryCode]}\n${me.homingToBase && me.status === 'FREE_PATROLLING' ? '🟢 Свободен, идёт на базу' : STATUS_TEXT[me.status] || me.status}\n` +
          `🏠 База: ${esc(this.#facilityName(me.baseId))}\n🚐 ${me.vehicle === 'APRON_VEHICLE' ? 'Закреплён спецавтомобиль' : 'Пешком'}\n` +
          `📋 Вызовов за смену: ${me.dispatchedCount || 0}\n` +
          (task ? `\nСейчас: стоянка <b>${esc(stand(task.standLabel))}</b> — ${esc(task.defectLabel || task.categoryLabel)}` : '\nВызова сейчас нет.') +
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

  #facilityName(id) {
    return this.hub.engine.getFacilities().find(f => f.id === id)?.name || id;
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

  /** Что из происходящего стоит сообщить начальнику */
  async #scanLead(chat) {
    const s = chat.state;
    if (!s) return;
    const { chatId } = chat;
    const active = s.tasks.filter(t => t.status !== 'COMPLETED');
    // Первый снимок — точка отсчёта, о старом не сообщаем
    if (!chat.leadSeen) {
      chat.leadSeen = { tasks: new Set(s.tasks.map(t => t.id)), esc: new Set(active.filter(t => t.escalation).map(t => t.id)), late: new Set(), notes: new Set(s.notifications.map(n => n.id + n.status)), queueAt: null };
      return;
    }
    const seen = chat.leadSeen;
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

    for (const t of active) {
      if (t.escalation && !seen.esc.has(t.id)) {
        seen.esc.add(t.id);
        const e = t.escalation;
        const why = e.reason === 'SLA_BREACH' ? `лучший ETA ${e.bestEtaMinutes} мин — на ${e.minutesOver} мин дольше регламента`
          : e.reason === 'NO_QUALIFIED_FREE' ? `все допущенные заняты (${e.busyQualified})` : 'нет допущенных сотрудников';
        await this.#send(chatId, `⚠️ <b>Эскалация</b> · стоянка <b>${esc(stand(t.standLabel))}</b>\n${why}. Нужно ваше решение.`,
          { reply_markup: { inline_keyboard: [[{ text: 'Открыть вызов', callback_data: `t:${t.id}` }]] } });
      }
      const age = t.createdAtSimSec != null ? s.simClockSec - t.createdAtSimSec : 0;
      if (age > 15 * 60 && t.arrivedCount < Math.max(1, t.crew.length) && !seen.late.has(t.id)) {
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

  #summary(chat) {
    const s = this.hub.engine.getState();
    const active = s.tasks.filter(t => t.status === 'DISPATCHED' || t.status === 'WORKING');
    const queued = s.tasks.filter(t => t.status === 'QUEUED');
    const aog = s.tasks.filter(t => t.status !== 'COMPLETED' && t.priority === 'AOG');
    const within = s.dispatchStats.length ? Math.round(100 * s.dispatchStats.filter(x => x.within15).length / s.dispatchStats.length) : null;
    const free = { B1: 0, B2: 0, A: 0 };
    for (const w of s.workers) if (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING') free[w.categoryCode]++;
    const weather = { CLEAR: 'ясно', RAIN: 'дождь', BLIZZARD: 'метель', ICE: 'гололёд', FOG: 'туман', NIGHT: 'ночь' }[s.weatherMode] || s.weatherMode;
    return this.#send(chat.chatId,
      `📊 <b>Смена · ${clock(s.simClockSec)}</b>${s.isPaused ? ' · ⏸ пауза' : ''}\n` +
      `🌤 Погода: ${weather}${s.activeScenarioName ? ` · сценарий «${esc(s.activeScenarioName)}»` : ''}\n\n` +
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
    if (text === BTN.newCall || text === '/new') return this.#enqueue(chatId, () => this.#standPicker(chatId));
    if (text === BTN.scenarios || text === '/scenarios') {
      return this.#enqueue(chatId, () => this.#send(chatId, '🎬 <b>Сценарии проверки</b> — запускаются на всей смене, видно в диспетчерской и у инженеров:', {
        reply_markup: { inline_keyboard: Object.entries(this.lib.SCENARIO_NAMES).map(([id, name]) => [{ text: name, callback_data: `sc:${id}` }]) }
      }));
    }
    if (text === BTN.pause || text === '/pause') {
      return this.#enqueue(chatId, () => {
        const paused = this.hub.engine.getState().isPaused;
        const err = this.hub.execute(this.#who(chat), { type: 'SET_PAUSED', paused: !paused });
        return this.#send(chatId, err ? 'Не получилось.' : paused ? '▶️ Время смены идёт.' : '⏸ Смена на паузе. Ещё раз «⏯ Пауза» — продолжить.');
      });
    }
    return this.#enqueue(chatId, () => this.#send(chatId, 'Кнопки внизу 👇', { reply_markup: LEAD_KEYBOARD }));
  }

  #callsList(chat) {
    const s = this.hub.engine.getState();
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
    return `<b>Стоянка ${esc(stand(t.standLabel))}</b> · ${PRIORITY_TEXT[t.priority] || t.priority}\n` +
      `${esc(t.defectLabel || t.categoryLabel)}\n✈️ ${esc(String(t.aircraftType).split(' (')[0])}\n` +
      (age != null ? `⏱ С момента вызова: ${minSec(age)}${age > 900 ? ' — <b>норматив сорван</b>' : ''}\n` : '') +
      (t.part ? `📦 Деталь: ${esc(t.part.name)}\n` : '') +
      (t.escalation ? `⚠️ Эскалация: нужна ваша реакция\n` : '') +
      `\n<b>Бригада</b>\n${crew}`;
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
    const s = this.hub.engine.getState();
    const by = {};
    for (const c of ['B1', 'B2', 'A']) by[c] = { free: 0, busy: 0 };
    for (const w of s.workers) by[w.categoryCode][w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING' ? 'free' : 'busy']++;
    const busy = s.workers.filter(w => w.currentTaskId).slice(0, 12).map(w => {
      const t = s.tasks.find(x => x.id === w.currentTaskId);
      return `${STATUS_TEXT[w.status]?.slice(0, 2) || '•'} ${esc(w.name)} → ${esc(stand(t?.standLabel))}`;
    });
    const tg = [...this.chats.values()].filter(c => c.kind === 'WORKER').length;
    return this.#send(chat.chatId,
      `👷 <b>Смена · ${s.workers.length} чел.</b>\n` +
      ['B1', 'B2', 'A'].map(c => `${CATEGORY_PLURAL[c]}: свободны <b>${by[c].free}</b>, заняты ${by[c].busy}`).join('\n') +
      `\n📱 В боте: ${tg} чел.` +
      (busy.length ? `\n\n<b>На вызовах</b>\n${busy.join('\n')}` : ''));
  }

  #standPicker(chatId, messageId) {
    const stands = this.hub.engine.getStands();
    const rows = [];
    for (let i = 0; i < stands.length; i += 4) rows.push(stands.slice(i, i + 4).map(st => ({ text: st.label, callback_data: `ns:${st.id}` })));
    const text = '➕ <b>Новый вызов</b>\nШаг 1 из 2 — стоянка:';
    return messageId
      ? this.#edit(chatId, messageId, { text, markup: { inline_keyboard: rows } })
      : this.#send(chatId, text, { reply_markup: { inline_keyboard: rows } });
  }

  async #leadCallback(chat, cq, data, answer) {
    const { chatId } = chat;
    const mid = cq.message?.message_id;
    const s = this.hub.engine.getState();
    const who = this.#who(chat);
    const sep = data.indexOf(':');
    const op = sep < 0 ? data : data.slice(0, sep);
    const arg = sep < 0 ? '' : data.slice(sep + 1);

    if (op === 'new') { await answer(); return this.#enqueue(chatId, () => this.#standPicker(chatId)); }
    if (op === 'ns') {
      const st = this.hub.engine.getStands().find(x => x.id === arg);
      if (!st) return answer('Нет такой стоянки', true);
      await answer();
      return this.#edit(chatId, mid, {
        text: `➕ <b>Новый вызов · стоянка ${esc(st.label)}</b> (${esc(String(st.aircraftType).split(' (')[0])})\nШаг 2 из 2 — неисправность:`,
        markup: { inline_keyboard: [
          ...this.lib.DEFECT_TYPES.map(d => [{ text: `${this.lib.isAogDefect?.(d.id) ? '🔴 ' : ''}${d.name}`, callback_data: `nd:${st.id}|${d.id}` }]),
          [{ text: '↩ Другая стоянка', callback_data: 'nb' }]
        ] }
      });
    }
    if (op === 'nb') { await answer(); return this.#standPicker(chatId, mid); }
    if (op === 'nd') {
      const [standId, defectId] = arg.split('|');
      const st = this.hub.engine.getStands().find(x => x.id === standId);
      const task = st && this.lib.buildCallTask({ id: `TG-${this.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`, stand: st, defectId });
      if (!task) return answer('Не получилось собрать вызов', true);
      const err = this.hub.execute(who, { type: 'CREATE_CALL', task });
      if (err) return answer(`Вызов не создан: ${err}`, true);
      chat.watch.set(task.id, { reported: false });
      chat.leadSeen?.tasks.add(task.id);
      await answer('✅ Вызов создан');
      return this.#edit(chatId, mid, { text: `✅ <b>Вызов создан</b> · стоянка ${esc(st.label)}\n${esc(task.defectLabel)} · ${PRIORITY_TEXT[task.priority]}\nСистема подбирает бригаду — сообщу, кого назначила.` });
    }
    if (op === 'sc') {
      const err = this.hub.execute(who, { type: 'RUN_SCENARIO', scenarioId: arg });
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
      const err = this.hub.execute(who, { type: 'PROMOTE_AOG', taskId: arg });
      await answer(err ? 'Не получилось' : '🔴 Вызов переведён в AOG — система перехватит ближайших');
      const t = this.hub.engine.getState().tasks.find(x => x.id === arg);
      if (t) return this.#edit(chatId, mid, { text: this.#taskCard(t, this.hub.engine.getState()), markup: this.#taskButtons(t) });
      return;
    }
    if (op === 'tx') {
      await answer();
      return this.api.call('editMessageReplyMarkup', { chat_id: chatId, message_id: mid, reply_markup: { inline_keyboard: [[
        { text: '✖ Да, отменить вызов', callback_data: `tx!:${arg}` }, { text: '↩ Нет', callback_data: `t:${arg}` }
      ]] } }).catch(() => {});
    }
    if (op === 'tx!') {
      const err = this.hub.execute(who, { type: 'CANCEL_CALL', taskId: arg });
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
    { command: 'lead', description: 'Войти как начальник смены' },
    { command: 'help', description: 'Что умеет бот' },
    { command: 'logout', description: 'Выйти' }
  ] }).catch(() => {});
  await api.call('setMyShortDescription', { short_description: 'LineOps — вызовы ОТО на перроне: маршрут, «Принял», тревога AOG.' }).catch(() => {});
  await api.call('setMyDescription', { description:
    'Корпоративный бот LineOps: вызовы оперативного ТО воздушных судов на перроне.\n\n' +
    'Инженеру — вызов с картинкой маршрута, кнопки «Принял» / «Не могу», тревога AOG, статус и допуски.\n' +
    'Начальнику смены — сводка, вызовы, эскалации и новый вызов в два нажатия.\n\n' +
    'Войти: отсканируйте QR-код в карточке сотрудника или пришлите свой ID.'
  }).catch(() => {});
}
