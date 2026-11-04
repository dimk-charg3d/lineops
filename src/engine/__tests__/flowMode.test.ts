/**
 * Режим «Поток вызовов»: не все стоянки сразу, а ровный реалистичный поток.
 * Одновременно открыто не больше десяти вызовов, медиана — 6–7.
 */
import { describe, expect, it } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { FLOW_MAX_OPEN, FLOW_START_CALLS } from '../scenarios';
import { SVO_STANDS } from '../../constants';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const openCount = (e: ShiftEngine) => e.getState().tasks.filter(t => t.status !== 'COMPLETED').length;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/** Прогон потока: число открытых вызовов каждые 10 сим-секунд */
const runFlow = (seed: number, simMinutes: number) => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(seed), simSpeed: 5 });
  engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'hellish' });
  const initial = openCount(engine);
  const samples: number[] = [];
  let since = 0;
  for (let t = 0; t < (simMinutes * 60) / 5; t += 0.5) {
    clock += 500; engine.advance(0.5);
    since += 2.5;
    if (since >= 10) { since = 0; samples.push(openCount(engine)); }
  }
  return { engine, initial, samples };
};

describe('поток вызовов', () => {
  it('старт мягкий: несколько вызовов, а не по вызову на каждой стоянке', () => {
    const { initial } = runFlow(1, 0);
    expect(initial).toBe(FLOW_START_CALLS);
    expect(initial).toBeLessThan(SVO_STANDS.length / 10);
  });

  it('одновременно не больше десяти, медиана 6–7', () => {
    const all: number[] = [];
    for (const seed of [1, 2, 3]) {
      const { samples } = runFlow(seed, 90);
      expect(Math.max(...samples)).toBeLessThanOrEqual(FLOW_MAX_OPEN);
      all.push(...samples);
    }
    const med = median(all);
    expect(med).toBeGreaterThanOrEqual(6);
    expect(med).toBeLessThanOrEqual(7);
  }, 120000);

  it('поток живой: нагрузка плавает, а не стоит на одном числе', () => {
    const { samples } = runFlow(2, 90);
    expect(new Set(samples).size).toBeGreaterThanOrEqual(4);
    expect(Math.min(...samples)).toBeLessThanOrEqual(5);
  }, 60000);

  it('AOG в потоке редки: порядка десятой доли', () => {
    const { engine } = runFlow(3, 90);
    const all = engine.getState().allHistoricalTasks;
    expect(all.length).toBeGreaterThan(30);
    expect(all.filter(t => t.priority === 'AOG').length / all.length).toBeLessThan(0.2);
  }, 60000);
});
