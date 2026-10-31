import { describe, it, expect, beforeEach, vi } from 'vitest';
import { loadSession, saveSession, tokenExpiresAt, loadAirportRooms, saveAirportRoom } from '../serverLink';

/** Хранилище браузера в памяти: тесты идут в Node */
const memStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear() };
};
vi.stubGlobal('localStorage', memStorage());
vi.stubGlobal('sessionStorage', memStorage());

const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

describe('вход не вылетает: сессия и коды смен по аэропортам', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

  it('срок токена читается и у JWT, и у прежнего вида', () => {
    expect(tokenExpiresAt(`${b64({ alg: 'HS256' })}.${b64({ exp: 100 })}.sig`)).toBe(100_000);
    expect(tokenExpiresAt(`${b64({ exp: 200 })}.sig`)).toBe(200_000);
    expect(tokenExpiresAt('мусор')).toBeNull();
  });

  it('сессия диспетчерской переживает закрытие вкладки; у приложения инженера своя', () => {
    saveSession({ token: 't1', role: 'DISPATCHER', login: 'ivanov', room: 'K7Q2' });
    saveSession({ token: 't2', role: 'ENGINEER', login: 'w-b1-01', room: 'K7Q2' }, 'engineer');
    sessionStorage.clear();
    expect(loadSession()?.token).toBe('t1');
    expect(loadSession('engineer')?.token).toBe('t2');
  });

  it('прежняя сессия из вкладки переносится', () => {
    sessionStorage.setItem('lineops.session', JSON.stringify({ token: 'old', role: 'DISPATCHER', login: 'd' }));
    expect(loadSession()?.token).toBe('old');
  });

  it('код смены за аэропортом — у каждого пользователя свой', () => {
    saveAirportRoom('ivanov', 'SVO', '1111');
    saveAirportRoom('ivanov', 'CUSTOM:abc', '2222');
    saveAirportRoom('petrov', 'SVO', '9999');
    expect(loadAirportRooms('ivanov')).toEqual({ SVO: '1111', 'CUSTOM:abc': '2222' });
    expect(loadAirportRooms('petrov')).toEqual({ SVO: '9999' });
  });
});
