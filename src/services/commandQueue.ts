/**
 * Очередь действий инженера на устройстве: связь на перроне пропадает, а ответ на вызов терять нельзя.
 * Действие сначала сохраняется, потом уходит на сервер: по одному и по порядку (сначала «Принял», затем AOG),
 * следующее — только после подтверждения предыдущего. У каждого действия свой номер (cid): подтверждение
 * могло потеряться, и повтор сервер не выполнит второй раз, а ответит как в первый.
 */
export interface QueuedCommand {
  cid: string;
  cmd: { type: string; [key: string]: unknown };
  /** Время по часам устройства: показать, сколько действие ждёт связи */
  at: number;
}

/** Без подтверждения дольше этого действие отправляется снова */
export const RESEND_MS = 5000;

interface QueueStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }

export class CommandQueue {
  private items: QueuedCommand[] = [];
  private seq = 0;
  private sentAt = 0;
  private sentCid: string | null = null;

  constructor(private key: string, private storage: QueueStorage | null, private now: () => number = Date.now) {
    try {
      const saved = JSON.parse(storage?.getItem(key) ?? '[]');
      if (Array.isArray(saved)) this.items = saved;
    } catch { /* повреждённая запись: начинаем с пустой очереди */ }
  }

  get pending(): readonly QueuedCommand[] { return this.items; }

  private save() {
    try { this.storage?.setItem(this.key, JSON.stringify(this.items)); } catch { /* хранилище недоступно: очередь живёт до закрытия вкладки */ }
  }

  /** Поставить действие. На один вызов действует последний ответ: передумал без связи — уйдёт только он */
  enqueue(cmd: QueuedCommand['cmd']): QueuedCommand {
    const item = { cid: `${this.now().toString(36)}-${++this.seq}`, cmd, at: this.now() };
    const replaces = (o: QueuedCommand) => {
      if (o.cid === this.sentCid) return false;
      if (cmd.type === 'RESPOND' && o.cmd.type === 'RESPOND' && o.cmd.notificationId === cmd.notificationId) return true;
      if (cmd.type === 'ARRIVED_ON_SITE' && o.cmd.type === 'ARRIVED_ON_SITE' && o.cmd.taskId === cmd.taskId) return true;
      if (cmd.type === 'FINISH_WORK' && o.cmd.type === 'FINISH_WORK' && o.cmd.taskId === cmd.taskId) return true;
      if (cmd.type === 'SET_PRIORITY' && o.cmd.type === 'SET_PRIORITY' && o.cmd.taskId === cmd.taskId) return true;
      if (cmd.type === 'MCC_FINDING' && o.cmd.type === 'MCC_FINDING' && o.cmd.taskId === cmd.taskId) return true;
      return false;
    };
    this.items = [...this.items.filter(o => !replaces(o)), item];
    this.save();
    return item;
  }

  /** Отправить первое действие, если оно ещё не в пути. send возвращает false, когда связи нет */
  flush(send: (msg: Record<string, unknown>) => boolean): void {
    const head = this.items[0];
    if (!head) return;
    if (this.sentCid === head.cid && this.now() - this.sentAt < RESEND_MS) return;
    if (send({ t: 'cmd', id: 0, cid: head.cid, cmd: head.cmd })) {
      this.sentCid = head.cid;
      this.sentAt = this.now();
    }
  }

  /** Связь оборвалась: то, что было в пути, при появлении связи уйдёт сразу, не дожидаясь паузы */
  linkLost(): void { this.sentCid = null; }

  /** Сервер ответил: действие обработано (принято или отклонено), повторять незачем */
  ack(cid: string): void {
    this.items = this.items.filter(o => o.cid !== cid);
    if (this.sentCid === cid) this.sentCid = null;
    this.save();
  }
}

/** Пока ответ в очереди, экран показывает его как данный: инженер не жмёт повторно, сирена замолкает */
export function withPendingAnswers<T extends { id: string; status: string }>(notifications: T[], pending: readonly QueuedCommand[]): T[] {
  if (!Array.isArray(notifications)) return [];
  if (!Array.isArray(pending) || pending.length === 0) return notifications;
  const answers = new Map<unknown, boolean>();
  for (const p of pending) if (p.cmd?.type === 'RESPOND') answers.set(p.cmd.notificationId, p.cmd.accept === true);
  if (answers.size === 0) return notifications;
  return notifications.map(n => (n.status === 'SENT' && answers.has(n.id) ? { ...n, status: answers.get(n.id) ? 'ACCEPTED' : 'DECLINED' } : n));
}
