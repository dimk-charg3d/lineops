import { describe, it, expect } from 'vitest';
import { phoneFor, telHref, employeePageUrl } from '../../utils/contact';

describe('контакты сотрудника', () => {
  const ids = [
    ...Array.from({ length: 22 }, (_, i) => `w-b1-${String(i + 1).padStart(2, '0')}`),
    ...Array.from({ length: 12 }, (_, i) => `w-b2-${String(i + 1).padStart(2, '0')}`),
    ...Array.from({ length: 6 }, (_, i) => `w-a-${String(i + 1).padStart(2, '0')}`)
  ];

  it('номер детерминирован и имеет вид мобильного', () => {
    expect(phoneFor('w-b1-01')).toBe(phoneFor('w-b1-01'));
    for (const id of ids) expect(phoneFor(id)).toMatch(/^\+7 9\d\d \d{3}-\d\d-\d\d$/);
  });

  it('у смены из 40 человек номера не повторяются', () => {
    expect(new Set(ids.map(phoneFor)).size).toBe(ids.length);
  });

  it('ссылка tel: содержит только цифры и плюс', () => {
    expect(telHref('+7 912 345-67-89')).toBe('tel:+79123456789');
  });

  it('страница сотрудника открывается по hash-маршруту и работает под префиксом', () => {
    expect(employeePageUrl('w-a-05', 'https://charg3d.ru/lineops/#/что-то')).toBe('https://charg3d.ru/lineops/#/engineer?w=w-a-05');
    expect(employeePageUrl('w 1', 'http://localhost:5173/')).toBe('http://localhost:5173/#/engineer?w=w%201');
  });
});
