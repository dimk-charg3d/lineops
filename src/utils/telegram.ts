/**
 * Корпоративный бот LineOps в Telegram: ссылка входа для сотрудника.
 *
 * Вход без пароля — по уникальному ID сотрудника (тестовый стенд): ссылка
 * t.me/<бот>?start=<ID> открывает бота, и он сразу знает, кто это. Тот же
 * ID можно просто написать боту.
 */

/** Имя бота задаётся при сборке (VITE_TELEGRAM_BOT), по умолчанию — стендовый */
export const TELEGRAM_BOT: string = (import.meta.env?.VITE_TELEGRAM_BOT as string | undefined) || 'lineops_bot';

/** Ссылка входа в бота; start — ID сотрудника или код роли */
export function botLink(start: string, bot: string = TELEGRAM_BOT): string {
  return `https://t.me/${bot}?start=${encodeURIComponent(start)}`;
}
