/**
 * Контакты сотрудника: служебный номер и ссылка на его личную страницу.
 *
 * Номера в демонстрации синтетические. Они выводятся из ID сотрудника, поэтому
 * у одного человека номер всегда один и тот же, а при пересборке смены новые
 * сотрудники получают свои номера без хранилища и без ручного ввода.
 */

/** FNV-1a, 32 бита: быстрый детерминированный хэш строки */
function fnv1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** «+7 9XX XXX-XX-XX»: мобильный номер, детерминированный по ID сотрудника */
export function phoneFor(workerId: string): string {
  // Два независимых хэша: код оператора 9XX и семь цифр абонента XXX-XX-XX
  const a = fnv1a(workerId);
  const b = fnv1a(`${workerId}#lineops`);
  const op = 900 + (a % 100);
  const sub = String(b % 10_000_000).padStart(7, '0');
  return `+7 ${op} ${sub.slice(0, 3)}-${sub.slice(3, 5)}-${sub.slice(5)}`;
}

/** Номер для ссылки tel: — только цифры и плюс */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

/**
 * Адрес личной страницы сотрудника. Строится от адреса текущей страницы,
 * поэтому работает и в корне, и под префиксом публикации (/lineops/).
 */
export function employeePageUrl(workerId: string, base: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/'): string {
  const u = new URL(base);
  u.hash = `#/engineer?w=${encodeURIComponent(workerId)}`;
  return u.toString();
}
