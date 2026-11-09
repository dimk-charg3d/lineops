/** Подложка живой карты: проверка сохранённого, вписывание в схему, подгонка, хранение */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_FIT, fittedRect, loadUnderlay, nudge, parseUnderlay, saveUnderlay, underlayPlacement, type MapUnderlay } from '../mapUnderlay';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const base: MapUnderlay = { src: PNG, w: 2000, h: 1000, name: 'схема.png', visible: true, opacity: 0.5, fit: NO_FIT };

describe('подложка: расчёт', () => {
  it('вписывается в границы схемы с сохранением пропорций и по центру', () => {
    expect(fittedRect(2000, 1000, { x: 100, y: 100, w: 400, h: 400 })).toEqual({ x: 100, y: 200, w: 400, h: 200 });
    expect(fittedRect(1000, 2000, { x: 0, y: 0, w: 400, h: 400 })).toEqual({ x: 100, y: 0, w: 200, h: 400 });
  });

  it('поправка: сдвиг в долях ширины, масштаб, поворот', () => {
    const b = { x: 0, y: 0, w: 400, h: 400 };
    expect(underlayPlacement(base, b)).toEqual({ cx: 200, cy: 200, w: 400, h: 200, rad: 0 });
    const p = underlayPlacement({ ...base, fit: { dx: 0.1, dy: -0.05, scale: 1.5, rotation: 90 } }, b);
    expect(p).toMatchObject({ cx: 240, cy: 180, w: 600, h: 300 });
    expect(p.rad).toBeCloseTo(Math.PI / 2);
  });

  it('стрелки: обычный и точный шаг, пределы', () => {
    expect(nudge(NO_FIT, 'right', false).dx).toBe(0.02);
    expect(nudge(NO_FIT, 'right', true).dx).toBe(0.0025);
    expect(nudge(NO_FIT, 'cw', false).rotation).toBe(1);
    expect(nudge(nudge(NO_FIT, 'bigger', false), 'smaller', false).scale).toBeCloseTo(1, 3);
    let f = NO_FIT;
    for (let i = 0; i < 500; i++) f = nudge(f, 'smaller', false);
    expect(f.scale).toBe(0.2);
  });

  it('сохранённое проверяется: не картинка — не показывается, числа приводятся к пределам', () => {
    expect(parseUnderlay({ ...base, src: 'javascript:alert(1)' })).toBeNull();
    expect(parseUnderlay({ ...base, src: 'data:text/html;base64,AAAA' })).toBeNull();
    expect(parseUnderlay(null)).toBeNull();
    const u = parseUnderlay({ ...base, opacity: 7, fit: { dx: 9, dy: 'x', scale: 0, rotation: 999 } })!;
    expect(u.opacity).toBe(1);
    expect(u.fit).toEqual({ dx: 2, dy: 0, scale: 0.2, rotation: 180 });
  });
});

describe('подложка: хранение', () => {
  let store: Map<string, string>;
  let writes: string[];
  beforeEach(() => {
    store = new Map();
    writes = [];
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { writes.push(k); store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('своя у каждого аэродрома; картинка пишется один раз, подгонка — отдельно', () => {
    expect(saveUnderlay('SVO', base)).toBe(true);
    expect(saveUnderlay('SVO', { ...base, fit: nudge(base.fit, 'left', false) })).toBe(true);
    expect(saveUnderlay('SVO', { ...base, visible: false })).toBe(true);
    expect(writes.filter(k => k.includes('.img.'))).toHaveLength(1);
    expect(loadUnderlay('SVO')).toMatchObject({ src: PNG, visible: false });
    expect(loadUnderlay('CUSTOM')).toBeNull();
    saveUnderlay('SVO', null);
    expect(loadUnderlay('SVO')).toBeNull();
  });

  it('хранилище переполнено — false, а не исключение', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('QuotaExceeded'); }, removeItem: () => undefined });
    expect(saveUnderlay('CUSTOM', base)).toBe(false);
  });
});
