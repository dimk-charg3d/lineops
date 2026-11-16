import { ChatContact, ChatMessage, ChatRole } from '../types/chat';
import { OtoTask, Worker } from '../types';

export const CHAT_STORAGE_PREFIX = 'lineops.linetime.messages.';
export const BROADCAST_CHANNEL_NAME = 'lineops_linetime';

/**
 * Определение текущей стоянки и борта сотрудника по активным задачам смены
 */
export function findWorkerStand(workerId: string, tasks: OtoTask[] = []): { stand: string; tail?: string } | null {
  for (const t of tasks) {
    if (t.status !== 'COMPLETED' && t.crew?.some(m => m.workerId === workerId)) {
      return { stand: t.standLabel, tail: t.tailNumber };
    }
  }
  return null;
}

/**
 * Форматирование имени отправителя/контакта по правилам LineTime:
 * - Инженер на заказе: «Стоянка <номер>, <Фамилия И.О.>»
 * - Инженер без заказа: «<Фамилия И.О.>»
 * - Пилот: «Стоянка <номер> [<борт>] · Пилот» или «Борт <борт> · Пилот»
 * - Диспетчер: «Диспетчер (<Фамилия И.О.>)» или «Диспетчерская ОТО»
 */
export function formatContactLabel(contact: {
  name: string;
  role: ChatRole | string;
  stand?: string | null;
  tail?: string | null;
}): string {
  if (contact.role === 'PILOT') {
    const standPart = contact.stand ? `Стоянка ${contact.stand}` : '';
    const tailPart = contact.tail ? `[${contact.tail}]` : '';
    const loc = [standPart, tailPart].filter(Boolean).join(' ');
    return loc ? `${loc} · Пилот` : (contact.name || 'Пилот');
  }
  if (contact.role === 'DISPATCHER' || contact.role === 'SHIFT_LEAD') {
    return contact.name || (contact.role === 'SHIFT_LEAD' ? 'Начальник смены' : 'Диспетчерская ОТО');
  }
  // Инженер / авиатехник: если выполняет заказ — отображаем номер стоянки, иначе только ФИО
  if (contact.stand) {
    return `Стоянка ${contact.stand}, ${contact.name}`;
  }
  return contact.name;
}

/**
 * Загрузка сохранённой истории сообщений смены
 */
export function loadChatHistory(room: string): ChatMessage[] {
  try {
    const raw = localStorage.getItem(`${CHAT_STORAGE_PREFIX}${room || 'local'}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Сохранение истории сообщений смены (хранятся последние 300 сообщений)
 */
export function saveChatHistory(room: string, messages: ChatMessage[]): void {
  try {
    const trimmed = messages.slice(-300);
    localStorage.setItem(`${CHAT_STORAGE_PREFIX}${room || 'local'}`, JSON.stringify(trimmed));
  } catch {
    // квота localStorage
  }
}

/**
 * Создание или открытие канала широковещания для синхронизации вкладок
 */
export function openChatBroadcast(room: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(`${BROADCAST_CHANNEL_NAME}_${room || 'local'}`);
  } catch {
    return null;
  }
}
