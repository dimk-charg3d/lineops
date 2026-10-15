/**
 * Корпоративный бот LineOps в Telegram: ссылка входа для сотрудника.
 *
 * Вход без пароля — по ID сотрудника в своей смене (тестовый стенд): ссылка
 * t.me/<бот>?start=K7Q2_B1-07 открывает бота, и он сразу знает, кто это и
 * из какой смены. ID живёт, пока жива смена.
 */

/** Имя бота задаётся при сборке (VITE_TELEGRAM_BOT), по умолчанию — стендовый */
export const TELEGRAM_BOT: string = (import.meta.env?.VITE_TELEGRAM_BOT as string | undefined) || 'lineops_bot';

/** w-b1-07 в смене K7Q2 → K7Q2-B1-07: этот ID человек видит и присылает боту */
export function externalWorkerId(room: string, workerId: string): string {
  return `${room}-${workerId.replace(/^w-/, '').toUpperCase()}`;
}

/** Параметр ссылки Telegram: K7Q2_B1-07 (после кода смены — «_», так велит Telegram) */
export function workerStart(room: string, workerId: string): string {
  return `${room}_${workerId.replace(/^w-/, '').toUpperCase()}`;
}

export const leadStart = (room: string) => `${room}_LEAD`;

/** Ссылка входа в бота; start — ID сотрудника или код роли */
export function botLink(start: string, bot: string = TELEGRAM_BOT): string {
  return `https://t.me/${bot}?start=${encodeURIComponent(start)}`;
}
