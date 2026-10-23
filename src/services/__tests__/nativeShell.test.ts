import { describe, it, expect, afterEach, vi } from 'vitest';
import { callNotificationText, isNativeApp, nativeCall, nativeShift } from '../nativeShell';
import type { CrewNotification } from '../../types';

const call = {
  id: 'N1', priority: 'AOG', standLabel: 'E38', aircraftType: 'A320', defectLabel: 'Течь гидросистемы',
  etaMinutes: 4, vehicleLabel: 'Спецавтомобиль'
} as CrewNotification;

describe('Android-оболочка приложения инженера', () => {
  afterEach(() => { delete (globalThis as { window?: unknown }).window; });

  it('уведомление о вызове: срочность, стоянка, борт, неисправность, время в пути', () => {
    expect(callNotificationText(call)).toEqual({
      title: 'AOG · Вызов на стоянку E38',
      text: 'A320 · Течь гидросистемы · 4 мин в пути · Спецавтомобиль'
    });
    expect(callNotificationText({ ...call, priority: 'ROUTINE', vehicleLabel: '' }).title).toBe('Вызов на стоянку E38');
    expect(callNotificationText({ ...call, etaMinutes: 0.8 }).text).toContain('1 мин в пути');
  });

  it('в браузере без оболочки ничего не делает', () => {
    expect(isNativeApp()).toBe(false);
    expect(() => { nativeShift(true); nativeCall(call); nativeCall(null); }).not.toThrow();
  });

  it('в приложении передаёт смену и вызов оболочке', () => {
    const api = { shift: vi.fn(), call: vi.fn(), clearCall: vi.fn() };
    (globalThis as { window?: unknown }).window = { LineOpsNative: api };
    expect(isNativeApp()).toBe(true);
    nativeShift(true, 'Иванов · B1');
    nativeCall(call);
    nativeCall(null);
    expect(api.shift).toHaveBeenCalledWith(true, 'Иванов · B1');
    expect(api.call).toHaveBeenCalledWith('N1', 'AOG · Вызов на стоянку E38', expect.any(String), true);
    expect(api.clearCall).toHaveBeenCalledOnce();
  });
});
