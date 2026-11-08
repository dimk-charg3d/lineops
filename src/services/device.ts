/**
 * Отпечаток устройства. У каждого браузера свой постоянный случайный номер (хранится в нём же)
 * и описание «Chrome · Windows». При входе они уходят на сервер; сервер кладёт в токен короткий
 * код (#7F3A) — по нему в журнале видно, кто и с какого места отправил команду.
 */
const KEY = 'lineops.device.v1';

export interface DeviceInfo { id: string; label: string }

function browserOf(ua: string): string {
  if (/YaBrowser\//.test(ua)) return 'Яндекс Браузер';
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'браузер';
}

function systemOf(ua: string): string {
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
  if (/Linux/.test(ua)) return 'Linux';
  return '';
}

/** Описание устройства для людей: «телефон · Chrome · Android», «Firefox · Linux» */
export function deviceLabel(ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''): string {
  const phone = /Mobi|Android|iPhone/.test(ua) ? 'телефон' : '';
  return [phone, browserOf(ua), systemOf(ua)].filter(Boolean).join(' · ');
}

function randomId(): string {
  const bytes = new Uint8Array(12);
  (globalThis.crypto ?? { getRandomValues: (a: Uint8Array) => a.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/** Номер устройства и описание; номер создаётся при первом обращении и дальше не меняется */
export function deviceInfo(): DeviceInfo {
  let id = '';
  try { id = localStorage.getItem(KEY) ?? ''; } catch { /* без хранилища */ }
  if (!/^[a-f0-9]{24}$/.test(id)) {
    id = randomId();
    try { localStorage.setItem(KEY, id); } catch { /* без хранилища: номер живёт до перезагрузки */ }
  }
  return { id, label: deviceLabel() };
}
