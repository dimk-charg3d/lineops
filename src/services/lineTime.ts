import { ArchivedChatSummary, ChatContact, ChatMessage, ChatRole } from '../types/chat';
import { OtoTask, Worker } from '../types';

export const CHAT_STORAGE_PREFIX = 'lineops.linetime.messages.';
export const CHAT_ARCHIVE_STORAGE_PREFIX = 'lineops.linetime.archive.';
export const CHAT_DELETED_FOR_ME_PREFIX = 'lineops.linetime.deleted_for_me.';
export const BROADCAST_CHANNEL_NAME = 'lineops_linetime';

/**
 * Загрузка списка сообщений, удалённых локально «у себя»
 */
export function loadDeletedForMe(room: string): Set<string> {
  try {
    const raw = localStorage.getItem(`${CHAT_DELETED_FOR_ME_PREFIX}${room || 'local'}`);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch {
    return new Set();
  }
}

/**
 * Сохранение списка сообщений, удалённых «у себя»
 */
export function saveDeletedForMe(room: string, ids: Set<string>): void {
  try {
    localStorage.setItem(`${CHAT_DELETED_FOR_ME_PREFIX}${room || 'local'}`, JSON.stringify(Array.from(ids)));
  } catch {
    // квота
  }
}

/** 7 дней активности чата стоянки в миллисекундах */
export const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Проверка, является ли вложение изображением (по Data URL, расширению или имени)
 */
export function isImageFile(url?: string | null, name?: string | null): boolean {
  if (url) {
    if (url.startsWith('data:image/') || url.includes('/images/') || url.match(/\.(png|jpe?g|webp|gif|svg|bmp|heic)(\?.*)?$/i)) {
      return true;
    }
  }
  if (name && name.match(/\.(png|jpe?g|webp|gif|svg|bmp|heic)$/i)) {
    return true;
  }
  return false;
}

/**
 * Проверка, является ли вложение видео (по Data URL, расширению или имени)
 */
export function isVideoFile(url?: string | null, name?: string | null): boolean {
  if (url) {
    if (url.startsWith('data:video/') || url.match(/\.(mp4|webm|mov|ogg)(\?.*)?$/i)) {
      return true;
    }
  }
  if (name && name.match(/\.(mp4|webm|mov|ogg)$/i)) {
    return true;
  }
  return false;
}

/**
 * Уникальный идентификатор чата «человек - стоянка»
 */
export function getStandChatId(stand: string, workerId: string): string {
  const cleanStand = String(stand || '').trim();
  const cleanWorker = String(workerId || '').trim();
  return `stand_${cleanStand}_${cleanWorker}`;
}

/**
 * Парсинг идентификатора чата «человек - стоянка»
 */
export function parseStandChatId(chatId: string): { stand: string; workerId: string } | null {
  if (!chatId || !chatId.startsWith('stand_')) return null;
  const parts = chatId.slice('stand_'.length).split('_');
  if (parts.length < 2) return null;
  const stand = parts[0];
  const workerId = parts.slice(1).join('_');
  return { stand, workerId };
}

/**
 * Проверка активности чата: если сотрудник назначен сейчас или было сообщение за последние 7 дней
 */
export function isChatActive(lastTimestamp: number, isCurrentlyAssigned: boolean, now = Date.now()): boolean {
  if (isCurrentlyAssigned) return true;
  if (!lastTimestamp || lastTimestamp <= 0) return false;
  return (now - lastTimestamp) < ONE_WEEK_MS;
}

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
 * Определение текущей активной заявки сотрудника
 */
export function findWorkerActiveTask(workerId: string, tasks: OtoTask[] = []): {
  taskId: string;
  stand: string;
  tail?: string;
  defectLabel?: string;
  taskLabel: string;
  crew: { workerId: string; workerName: string }[];
} | null {
  for (const t of tasks) {
    if (t.status !== 'COMPLETED' && t.crew?.some(m => m.workerId === workerId)) {
      const standPart = t.standLabel ? `ст. ${t.standLabel}` : '';
      const tailPart = t.tailNumber ? `[${t.tailNumber}]` : '';
      const loc = [standPart, tailPart].filter(Boolean).join(' ');
      const taskLabel = `${t.id}${loc ? ` (${loc})` : ''}`;
      return {
        taskId: t.id,
        stand: t.standLabel,
        tail: t.tailNumber,
        defectLabel: t.defectLabel || t.categoryLabel,
        taskLabel,
        crew: t.crew || []
      };
    }
  }
  return null;
}

/**
 * Форматирование имени отправителя/контакта по правилам LineTime:
 * - Инженер на заказе: «Стоянка <номер>, <Фамилия И.О.> [Заявка ...]»
 * - Инженер без заказа: «<Фамилия И.О.>»
 * - Пилот: «Стоянка <номер> [<борт>] · Пилот» или «Борт <борт> · Пилот»
 * - Диспетчер: «Диспетчер (<Фамилия И.О.>)» или «Диспетчерская ОТО»
 */
export function formatContactLabel(contact: {
  id?: string;
  name: string;
  role: ChatRole | string;
  stand?: string | null;
  tail?: string | null;
  taskLabel?: string | null;
}): string {
  const taskBadge = contact.taskLabel ? ` [${contact.taskLabel}]` : '';
  if (contact.id?.startsWith('stand_')) {
    const parsed = parseStandChatId(contact.id);
    const stand = contact.stand || parsed?.stand;
    if (stand) {
      return `Стоянка ${stand}${contact.name ? `, ${contact.name}` : ''}${taskBadge}`;
    }
  }
  if (contact.role === 'PILOT') {
    const standPart = contact.stand ? `Стоянка ${contact.stand}` : '';
    const tailPart = contact.tail ? `[${contact.tail}]` : '';
    const loc = [standPart, tailPart].filter(Boolean).join(' ');
    const base = loc ? `${loc} · Пилот` : (contact.name || 'Пилот');
    return `${base}${taskBadge}`;
  }
  if (contact.role === 'SHIFT_LEAD') {
    return (contact.name || 'Начальник смены') + taskBadge;
  }
  if (contact.role === 'DISPATCHER') {
    return (contact.name || 'Диспетчерская ОТО') + taskBadge;
  }
  // Инженер / авиатехник: если выполняет заказ — отображаем номер стоянки, иначе только ФИО
  const baseName = contact.name || 'Инженер ОТО';
  if (contact.stand) {
    return `Стоянка ${contact.stand}, ${baseName}${taskBadge}`;
  }
  return `${baseName}${taskBadge}`;
}

/**
 * Загрузка архива чатов (последние 100 чатов)
 */
export function loadChatArchive(room: string): ArchivedChatSummary[] {
  try {
    const raw = localStorage.getItem(`${CHAT_ARCHIVE_STORAGE_PREFIX}${room || 'local'}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 100) : [];
  } catch {
    return [];
  }
}

/**
 * Сохранение архива чатов (до 100 чатов)
 */
export function saveChatArchive(room: string, archive: ArchivedChatSummary[]): void {
  try {
    const trimmed = archive.slice(0, 100);
    localStorage.setItem(`${CHAT_ARCHIVE_STORAGE_PREFIX}${room || 'local'}`, JSON.stringify(trimmed));
  } catch {
    // квота localStorage
  }
}

const IDB_NAME = 'lineops_linetime_idb';
const IDB_VERSION = 1;
const IDB_STORE = 'chat_history';

function openIDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Сохранение сообщений в IndexedDB (без лимитов квоты localStorage)
 */
export async function saveChatToIndexedDB(room: string, messages: ChatMessage[]): Promise<void> {
  const db = await openIDB();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    store.put(messages.slice(-500), room || 'local');
  } catch {
    // игнорируем ошибку транзакции
  }
}

/**
 * Загрузка сообщений из IndexedDB (полные данные с фото, аудио и видео)
 */
export async function loadChatFromIndexedDB(room: string): Promise<ChatMessage[] | null> {
  const db = await openIDB();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(room || 'local');
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Загрузка сохранённой истории сообщений смены из localStorage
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
 * Безопасное сохранение истории сообщений в localStorage с защитой от QuotaExceededError
 */
export function saveChatHistory(room: string, messages: ChatMessage[]): void {
  // Асинхронно сохраняем полные медиаданные в IndexedDB
  void saveChatToIndexedDB(room, messages);

  const key = `${CHAT_STORAGE_PREFIX}${room || 'local'}`;
  const trimmed = messages.slice(-300);

  try {
    localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Превышена квота (5 МБ): урезаем тяжёлые медиа-строки у старых сообщений
    try {
      const stripped = trimmed.map((m, idx, arr) => {
        if (idx < arr.length - 5) {
          return {
            ...m,
            photoUrl: m.photoUrl ? '[media]' : null,
            videoUrl: m.videoUrl ? '[media]' : null,
            audioUrl: m.audioUrl ? '[media]' : null,
            fileUrl: m.fileUrl ? '[media]' : null
          };
        }
        return m;
      });
      localStorage.setItem(key, JSON.stringify(stripped));
    } catch {
      // Экстренный сброс до текстовых метаданных
      try {
        const textOnly = trimmed.slice(-50).map(m => ({
          id: m.id,
          senderId: m.senderId,
          senderName: m.senderName,
          senderRole: m.senderRole,
          recipientId: m.recipientId,
          text: m.text,
          timestamp: m.timestamp,
          read: m.read,
          edited: m.edited,
          reactions: m.reactions
        }));
        localStorage.setItem(key, JSON.stringify(textOnly));
      } catch {
        // квота исчерпана полностью
      }
    }
  }
}

/**
 * Форматирование размера файла (Б, КБ, МБ)
 */
export function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

/**
 * Форматирование длительности аудио (М:СС)
 */
export function formatAudioDuration(seconds?: number | null): string {
  if (!seconds || seconds <= 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

/**
 * Чтение файла как Data URL
 */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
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
