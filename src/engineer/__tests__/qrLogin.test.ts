/** Вход по QR сотрудника: из ссылки в бота и из ссылки приложения — смена и сотрудник */
import { describe, expect, it } from 'vitest';
import { parseWorkerQr } from '../QrLogin';
import { botLink, leadStart, workerStart } from '../../utils/telegram';

describe('QR сотрудника', () => {
  it('ссылка в бота из карточки сотрудника', () => {
    expect(parseWorkerQr(botLink(workerStart('K7Q2', 'w-b1-07')))).toEqual({ room: 'K7Q2', workerId: 'w-b1-07' });
    expect(parseWorkerQr(botLink(workerStart('M3PA', 'w-a-12')))).toEqual({ room: 'M3PA', workerId: 'w-a-12' });
  });
  it('ссылка приложения инженера', () => {
    expect(parseWorkerQr('https://charg3d.ru/lineops/#/engineer?room=K7Q2&w=B1-07')).toEqual({ room: 'K7Q2', workerId: 'w-b1-07' });
    expect(parseWorkerQr('https://charg3d.ru/lineops/#/engineer?room=K7Q2&w=B1-07&pin=123456')).toEqual({ room: 'K7Q2', workerId: 'w-b1-07', pin: '123456' });
  });
  it('парсинг валидных ссылок с кодом смены LNPS и валидация PIN', () => {
    expect(parseWorkerQr(botLink(workerStart('LNPS', 'w-b1-07')))).toEqual({ room: 'LNPS', workerId: 'w-b1-07' });
    expect(parseWorkerQr('https://charg3d.ru/lineops/#/engineer?room=LNPS&w=B1-07')).toEqual({ room: 'LNPS', workerId: 'w-b1-07' });
    expect(parseWorkerQr('https://charg3d.ru/lineops/#/engineer?room=LNPS&w=B1-07&pin=4321')).toEqual({ room: 'LNPS', workerId: 'w-b1-07', pin: '4321' });
    // Некорректный PIN игнорируется
    expect(parseWorkerQr('https://charg3d.ru/lineops/#/engineer?room=LNPS&w=B1-07&pin=bad_pin')).toEqual({ room: 'LNPS', workerId: 'w-b1-07' });
    expect(parseWorkerQr('https://charg3d.ru/lineops/#/engineer?room=LNPS&w=B1-07&pin=1234567890')).toEqual({ room: 'LNPS', workerId: 'w-b1-07' });
  });
  it('чужой QR и QR начальника — не вход инженера', () => {
    expect(parseWorkerQr(botLink(leadStart('K7Q2')))).toBeNull();
    expect(parseWorkerQr('https://example.com/')).toBeNull();
    expect(parseWorkerQr('просто текст')).toBeNull();
  });
});
