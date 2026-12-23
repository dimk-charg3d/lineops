/**
 * Дёрганье шаттлов: между полными снимками сервер шлёт короткие такты. Если такт не несёт номер
 * отрезка, клиент ведёт маркер от новой точки к уже пройденной, и на каждом такте он прыгает назад.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error сервер написан на JS без объявлений типов
import { tickOf } from '../../../server/host.mjs';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { predictCouriers, SimClockTracker } from '../motionPredict';
import { smoothCouriers } from '../layers/couriers';
import type { Courier } from '../../services/partsLogistics';

const SPEED = 20;
const FRAME_MS = 16;

/** То, что делает клиент с тактом (hooks/useRemoteShift) */
const applyTick = (prev: Courier[], m: { c: [string, number, number, number | null, number][] }) => {
  const c = new Map(m.c.map(x => [x[0], x]));
  return prev.map(x => { const v = c.get(x.id); return v ? { ...x, x: v[1], y: v[2], currentSegmentIndex: v[3] ?? undefined, loadSecRemaining: v[4] } : x; });
};

function play(onFrame: (cs: Courier[]) => void) {
  let clock = 1_760_000_000_000;
  // SVO: на ВДНХ (режим по умолчанию) концепция ЗИП отключена, шаттлы не выезжают
  const e = new ShiftEngine({ airfieldMode: 'SVO', now: () => clock, simSpeed: SPEED });
  e.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'shuttles' });
  // Режим по умолчанию — SEMI: вызовы ждут одобрения диспетчера и шаттлы не выезжают.
  // Сценарий проверяет движение шаттлов, поэтому смена ставится в AUTO (как в motionPredict).
  e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  const tracker = new SimClockTracker();
  let view = e.getState().couriers;
  let sim = e.getState().simClockSec;
  let nextFull = 0, nextTick = 0;
  const inbox: { at: number; apply: () => void }[] = [];
  for (let t = 0; t < 40_000; t += FRAME_MS) {
    if (t % (FRAME_MS * 6) === 0) { clock += FRAME_MS * 6; e.advance((FRAME_MS * 6) / 1000); }
    if (t >= nextTick) {
      const s = e.getState();
      const jitter = 20 + ((t * 7919) % 300);
      if (t >= nextFull) { const snap = s.couriers; const clk = s.simClockSec; inbox.push({ at: t + jitter, apply: () => { view = snap; sim = clk; } }); nextFull = t + 4000; }
      else { const m = tickOf(s, 1); inbox.push({ at: t + jitter, apply: () => { view = applyTick(view, m as never); sim = m.sim; } }); }
      nextTick = t + 150;
    }
    inbox.sort((a, b) => a.at - b.at);
    while (inbox.length && inbox[0].at <= t) inbox.shift()!.apply();
    onFrame(predictCouriers(view, tracker.ahead(sim, SPEED, t)));
  }
}

describe('шаттл на карте идёт ровно', () => {
  it('такт несёт номер отрезка и остаток погрузки', () => {
    const e = new ShiftEngine();
    e.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'shuttles' });
    const m = tickOf(e.getState(), 1);
    expect(m.c.length).toBeGreaterThan(0);
    for (const row of m.c) expect(row).toHaveLength(5);
  });

  it('сглаженный маркер не прыгает: за кадр не дальше трёх расчётных шагов', () => {
    const smooth = new Map<string, { x: number; y: number }>();
    const prev = new Map<string, { x: number; y: number; st: string }>();
    let moving = 0, spikes = 0;
    play(raw => {
      for (const c of smoothCouriers(raw, smooth, FRAME_MS / 1000)) {
        const p = prev.get(c.id);
        if (p && c.status === 'DELIVERING' && p.st === c.status && !(c.loadSecRemaining ?? 0)) {
          moving++;
          const expected = (c.speedPctPerSimSec ?? 0.05) * SPEED * (FRAME_MS / 1000);
          if (Math.hypot(c.x - p.x, c.y - p.y) > expected * 3 + 0.002) spikes++;
        }
        prev.set(c.id, { x: c.x, y: c.y, st: c.status });
      }
    });
    expect(moving).toBeGreaterThan(200);
    // Единичные рывки — смена маршрута и полный снимок после долгой задержки
    expect(spikes / moving).toBeLessThan(0.01);
  }, 60000);
});
