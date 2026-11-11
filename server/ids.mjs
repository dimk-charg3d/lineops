/**
 * Коды смен и внешние ID сотрудников.
 *
 * Смена (симуляция) — код из 4 знаков без похожих букв и цифр: K7Q2.
 * Внутри ядра сотрудник — w-b1-07, снаружи (карточка, QR, бот) — K7Q2-B1-07:
 * ID действует только в своей смене и умирает вместе с ней.
 * В ссылке Telegram дефис после кода заменён на «_»: t.me/<бот>?start=K7Q2_B1-07.
 */
import { randomInt } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newRoomCode(taken = new Set()) {
  for (;;) {
    let code = '';
    for (let i = 0; i < 4; i++) code += ALPHABET[randomInt(ALPHABET.length)];
    if (!taken.has(code)) return code;
  }
}

export const isRoomCode = s => /^[A-Z0-9А-ЯЁ]{4}$/.test(String(s || '').toUpperCase());

/** w-b1-07 + K7Q2 → K7Q2-B1-07 */
export const externalWorkerId = (room, workerId) => `${room}-${String(workerId).replace(/^w-/, '').toUpperCase()}`;

/**
 * Разбор того, что человек прислал или отсканировал: K7Q2-B1-07, k7q2 b1 7,
 * K7Q2_B1-07, K7Q2_LEAD. null — не похоже на ID смены.
 * @returns {{ room: string, workerId?: string, lead?: true } | null}
 */
export function parseShiftId(raw) {
  const s = String(raw || '').trim().toUpperCase();
  const lead = s.match(/^([A-Z0-9А-ЯЁ]{4})[\s_-]*(LEAD|НАЧ|НАЧАЛЬНИК)$/);
  if (lead) return { room: lead[1], lead: true };
  const m = s.match(/^([A-Z0-9А-ЯЁ]{4})[\s_-]+(B1|B2|A|В1|В2|А)[\s_-]*(\d{1,2})$/);
  if (!m) return null;
  // Кириллические В/А, набранные с русской раскладки
  const cat = m[2].replace('В', 'B').replace('А', 'A').toLowerCase();
  return { room: m[1], workerId: `w-${cat}-${m[3].padStart(2, '0')}` };
}
