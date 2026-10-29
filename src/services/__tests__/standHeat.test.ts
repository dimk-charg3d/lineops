import { describe, it, expect } from 'vitest';
import { callCounts, computeStandHeat, heatWeights, sizeFactor, heatColor } from '../standHeat';
import type { Stand } from '../../types';
import { SVO_STANDS } from '../../constants';

const st = (id: string, x: number, y: number, aircraftType = 'Airbus A320-200'): Stand => ({ id, label: id, complex: 'NORTH' as never, x, y, aircraftType });

describe('тепловая карта стоянок', () => {
  it('широкофюзеляжный борт горячее узкофюзеляжного, региональный холоднее', () => {
    expect(sizeFactor('Boeing 777-300ER')).toBeGreaterThan(sizeFactor('Airbus A320-200'));
    expect(sizeFactor('Superjet 100')).toBeLessThan(sizeFactor('Airbus A320-200'));
  });

  it('густой ряд у пирса горячее одиночной дальней стоянки', () => {
    const row = Array.from({ length: 8 }, (_, i) => st(`R${i}`, 40 + i * 1.2, 40));
    const heat = computeStandHeat([...row, st('FAR', 90, 90)]);
    expect(heat.byStand.R4).toBeGreaterThan(heat.byStand.FAR);
    expect(Math.max(...Object.values(heat.byStand))).toBe(1);
    expect(Math.min(...Object.values(heat.byStand))).toBeGreaterThan(0);
  });

  it('стоянка ближе к полосе горячее такой же дальней', () => {
    const stands = [st('NEAR', 50, 22), st('FAR', 50, 90)];
    const rw = [{ a: { x: 10, y: 15 }, b: { x: 90, y: 15 } }];
    const heat = computeStandHeat(stands, rw);
    expect(heat.byStand.NEAR).toBeGreaterThan(heat.byStand.FAR);
  });

  it('поле жара: максимум в центре скопления, значения 0..1', () => {
    const cluster = Array.from({ length: 6 }, (_, i) => st(`C${i}`, 30 + (i % 3), 30 + Math.floor(i / 3)));
    const heat = computeStandHeat([...cluster, st('Z', 85, 85)], [], 40, 28);
    const { cols, rows, cells } = heat.field;
    expect(cells.length).toBe(cols * rows);
    let best = 0, at = 0;
    cells.forEach((v, i) => { if (v > best) { best = v; at = i; } });
    expect(best).toBeCloseTo(1, 5);
    expect(cells.every(v => v >= 0 && v <= 1.0000001)).toBe(true);
    const px = ((at % cols) + 0.5) / cols * 100, py = (Math.floor(at / cols) + 0.5) / rows * 100;
    expect(Math.abs(px - 31)).toBeLessThan(12);
    expect(py).toBeLessThan(60);
  });

  it('веса для расстановки лежат в [0.6; 2]', () => {
    const w = heatWeights(computeStandHeat(SVO_STANDS));
    const vals = Object.values(w);
    expect(Math.min(...vals)).toBeGreaterThanOrEqual(0.6);
    expect(Math.max(...vals)).toBeCloseTo(2, 5);
    expect(Object.keys(w).length).toBe(SVO_STANDS.length);
  });

  it('цвет: холодное прозрачнее горячего', () => {
    const alpha = (c: string) => Number(c.match(/,([\d.]+)\)$/)![1]);
    expect(alpha(heatColor(0.1))).toBeLessThan(alpha(heatColor(0.9)));
    expect(heatColor(1)).toContain('220,38,38');
  });

  it('пустой и одиночный список не ломают расчёт', () => {
    expect(Object.keys(computeStandHeat([]).byStand)).toEqual([]);
    expect(computeStandHeat([st('A', 10, 10)]).byStand.A).toBe(1);
  });
});

describe('люди расставляются по жару', () => {
  it('база с густой зоной широкофюзеляжных получает больше людей, чем база с таким же числом редких стоянок', async () => {
    const { spawnAirfieldShift } = await import('../shiftSpawner');
    const base = (id: string, x: number, y: number) => ({ id, kind: 'DUTY_STATION' as const, label: id, x, y, width: 6, height: 5 });
    const stand = (id: string, x: number, y: number, t: string) => ({ id, kind: 'STAND' as const, label: id, x, y, aircraftType: t, width: 4, height: 4 });
    const elements = [
      base('PTO_1', 20, 50), base('PTO_2', 80, 50),
      // слева шесть узкофюзеляжных вразброс, справа шесть широких в плотном ряду
      ...Array.from({ length: 6 }, (_, i) => stand(`L${i}`, 6 + (i % 3) * 12, 20 + Math.floor(i / 3) * 55, 'Airbus A320-200')),
      ...Array.from({ length: 6 }, (_, i) => stand(`R${i}`, 76 + (i % 3) * 3, 46 + Math.floor(i / 3) * 3, 'Boeing 777-300ER'))
    ];
    const workers = spawnAirfieldShift({ b1Count: 12, b2Count: 6, catACount: 6, vehiclesCount: 4, customElements: elements, customConnections: [], isCustomMode: true });
    const at = (id: string) => workers.filter(w => w.baseId === id).length;
    expect(at('PTO_2')).toBeGreaterThan(at('PTO_1'));
  });
});

describe('тепловая карта по настоящим вызовам', () => {
  const row = Array.from({ length: 6 }, (_, i) => st(`R${i}`, 30 + i * 1.2, 40));
  const far = st('FAR', 85, 85);

  it('частые вызовы на дальней стоянке делают её самой горячей, хотя модель считала её холодной', () => {
    const model = computeStandHeat([...row, far]);
    expect(model.byStand.FAR).toBeLessThan(model.byStand.R3);
    const real = computeStandHeat([...row, far], [], 0, 0, { FAR: 40 });
    expect(real.byStand.FAR).toBe(1);
    expect(real.byStand.FAR).toBeGreaterThan(real.byStand.R3);
    expect(real.observedCalls).toBe(40);
    expect(real.observedWeight).toBeGreaterThan(0.75);
  });

  it('мало вызовов — модель ещё весит много; вызовы на неизвестных стоянках не считаются', () => {
    const few = computeStandHeat([...row, far], [], 0, 0, { FAR: 1, NOPE: 50 });
    expect(few.observedCalls).toBe(1);
    expect(few.observedWeight).toBeLessThan(0.1);
  });

  it('счёт вызовов: AOG весит вдвое, ложные вызовы не считаются', () => {
    expect(callCounts([
      { standId: 'A' }, { standId: 'A', priority: 'AOG' }, { standId: 'B', cancelReason: 'ложный вызов' }, { standId: 'B', cancelReason: 'борт переставили' }
    ])).toEqual({ A: 3, B: 1 });
  });
});
