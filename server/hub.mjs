/**
 * Маршрутизация между диспетчерской и приложениями инженеров.
 *
 * Модуль не знает про сокеты и HTTP: клиент — это объект с методом send.
 * Поэтому правила (кто чьё сообщение может отправить, кто ведёт симуляцию,
 * что попадает в журнал) проверяются обычными тестами.
 *
 * Источник истины — диспетчерская вкладка: симуляция живёт в ней, сервер
 * хранит последний снимок, раздаёт его инженерам и пересылает ответы обратно.
 * Одновременно снимки принимаются от одной вкладки («ведущая»); остальные
 * диспетчерские подключения получают отказ not_host. Общее состояние для
 * нескольких диспетчеров — отдельный, более поздний этап.
 */

export const ROLES = { DISPATCHER: 'DISPATCHER', SHIFT_LEAD: 'SHIFT_LEAD', ENGINEER: 'ENGINEER' };

/** Ведущая вкладка теряет роль, если снимков нет дольше этого времени */
export const HOST_STALE_MS = 5000;

const isDesk = client => client.role === ROLES.DISPATCHER || client.role === ROLES.SHIFT_LEAD;

function validSnapshot(m) {
  return m && m.t === 'snapshot'
    && Array.isArray(m.workers) && Array.isArray(m.notifications) && Array.isArray(m.tasks)
    && typeof m.simClockSec === 'number';
}

export class Hub {
  /**
   * @param {{ store: ReturnType<typeof import('./store.mjs').openStore>, now?: () => number }} deps
   */
  constructor({ store, now = Date.now }) {
    this.store = store;
    this.now = now;
    this.clients = new Set();
    this.host = null;
    this.hostSeenAt = 0;
    this.snapshot = null;
    this.snapshotAt = 0;
    this.notifStatus = new Map();
    this.taskStatus = new Map();
  }

  /** Ведущая вкладка жива: подключена и присылала снимок недавно */
  hostAlive() {
    return !!this.host && this.clients.has(this.host) && this.now() - this.hostSeenAt <= HOST_STALE_MS;
  }

  engineerIds() {
    return [...new Set([...this.clients].filter(c => c.role === ROLES.ENGINEER).map(c => c.workerId))];
  }

  /** Есть ли такой сотрудник в текущей смене диспетчерской */
  hasWorker(workerId) {
    return !!this.snapshot && this.snapshot.workers.some(w => w.id === workerId);
  }

  /** Сотрудники смены для экрана входа инженера: только то, что нужно, чтобы выбрать себя */
  workerList() {
    if (!this.snapshot) return [];
    return this.snapshot.workers.map(w => ({ id: w.id, name: w.name, categoryCode: w.categoryCode }));
  }

  addClient(client) {
    this.clients.add(client);
    this.store.addEvent(this.now(), client.login, 'connect', { role: client.role, workerId: client.workerId ?? null });
    if (client.role === ROLES.ENGINEER) {
      this.#toHost({ t: 'hello', workerId: client.workerId });
      this.#sendSnapshotTo(client);
    }
  }

  removeClient(client) {
    if (!this.clients.delete(client)) return;
    this.store.addEvent(this.now(), client.login, 'disconnect', { role: client.role, workerId: client.workerId ?? null });
    if (client === this.host) {
      this.host = null;
      for (const c of this.clients) if (c.role === ROLES.ENGINEER) c.send({ t: 'host', online: false });
    }
    if (client.role === ROLES.ENGINEER && !this.engineerIds().includes(client.workerId)) {
      this.#toHost({ t: 'bye', workerId: client.workerId });
    }
  }

  /** Сообщение от клиента, уже прошедшего вход */
  onMessage(client, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (isDesk(client)) {
      if (msg.t === 'snapshot') this.#onSnapshot(client, msg);
      return;
    }
    if (client.role !== ROLES.ENGINEER) return;
    if (msg.t === 'ping') this.#sendSnapshotTo(client);
    else if (msg.t === 'respond') this.#onRespond(client, msg);
  }

  #onSnapshot(client, msg) {
    if (!validSnapshot(msg)) {
      client.send({ t: 'error', code: 'bad_snapshot' });
      return;
    }
    const now = this.now();
    if (this.host !== client) {
      if (this.hostAlive()) {
        client.send({ t: 'error', code: 'not_host' });
        return;
      }
      this.host = client;
      client.send({ t: 'host', online: true });
      this.store.addEvent(now, client.login, 'host_claimed', {});
      // Инженеры, подключившиеся до диспетчерской, ещё не отмечены в симуляции
      for (const id of this.engineerIds()) client.send({ t: 'hello', workerId: id });
    }
    this.hostSeenAt = now;
    this.#journalDiff(msg, client.login, now);
    this.snapshot = msg;
    this.snapshotAt = now;
    for (const c of this.clients) if (c.role === ROLES.ENGINEER) this.#sendSnapshotTo(c);
  }

  #onRespond(client, msg) {
    if (typeof msg.notificationId !== 'string' || typeof msg.accept !== 'boolean') return;
    const n = this.snapshot?.notifications.find(x => x.id === msg.notificationId);
    if (!n || n.workerId !== client.workerId) {
      client.send({ t: 'error', code: 'not_yours' });
      return;
    }
    if (n.status !== 'SENT') {
      client.send({ t: 'error', code: 'not_pending' });
      return;
    }
    if (!this.hostAlive()) {
      client.send({ t: 'error', code: 'no_dispatcher' });
      return;
    }
    this.store.addEvent(this.now(), client.login, msg.accept ? 'respond_accept' : 'respond_decline', {
      notificationId: n.id, taskId: n.taskId, workerId: n.workerId
    });
    this.#toHost({ t: 'respond', notificationId: n.id, accept: msg.accept, workerId: n.workerId });
  }

  #toHost(msg) {
    if (this.host && this.clients.has(this.host)) this.host.send(msg);
  }

  /** Инженер видит только себя, свои вызовы и задачи со своим участием */
  #sendSnapshotTo(client) {
    if (!this.snapshot) return;
    const id = client.workerId;
    const s = this.snapshot;
    client.send({
      t: 'snapshot',
      sentAtMs: this.snapshotAt,
      simClockSec: s.simClockSec,
      workers: s.workers.filter(w => w.id === id),
      notifications: s.notifications.filter(n => n.workerId === id),
      tasks: s.tasks.filter(t => t.crew.some(m => m.workerId === id))
    });
  }

  #journalDiff(snap, actor, now) {
    for (const n of snap.notifications) {
      const prev = this.notifStatus.get(n.id);
      if (prev !== n.status) {
        this.store.addEvent(now, actor, prev ? `notification_${n.status.toLowerCase()}` : 'notification_sent',
          { notificationId: n.id, taskId: n.taskId, workerId: n.workerId, standLabel: n.standLabel, etaMinutes: n.etaMinutes });
        this.notifStatus.set(n.id, n.status);
      }
    }
    for (const t of snap.tasks) {
      const prev = this.taskStatus.get(t.id);
      if (prev !== t.status) {
        this.store.addEvent(now, actor, prev ? `task_${String(t.status).toLowerCase()}` : 'task_created',
          { taskId: t.id, status: t.status });
        this.taskStatus.set(t.id, t.status);
      }
    }
    // Снимок не содержит завершённых задач: пропала из снимка — значит, закрыта
    const present = new Set(snap.tasks.map(t => t.id));
    for (const [id, status] of this.taskStatus) {
      if (status !== 'GONE' && !present.has(id)) {
        this.store.addEvent(now, actor, 'task_closed', { taskId: id });
        this.taskStatus.set(id, 'GONE');
      }
    }
  }
}
