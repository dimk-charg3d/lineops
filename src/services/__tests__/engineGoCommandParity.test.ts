/**
 * Golden-фикстура командного паритета TS ShiftEngine <-> Go internal/engine.
 *
 *   LINEOPS_UPDATE_GO=1 npx vitest run src/services/__tests__/engineGoCommandParity.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { resetWeatherOverrides } from '../../services/dijkstra';
import type { EngineCommand } from '../../engine/types';

const ROOT = path.resolve(__dirname, '../../..');
const FIXTURE = path.join(ROOT, 'engine-go/internal/engine/testdata/command_parity.json');
const UPDATE = process.env.LINEOPS_UPDATE_GO === '1';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface ParityStep {
  cmd?: EngineCommand;
  advanceSec?: number;
  advanceClockMs?: number;
}

function runScenario(name: string, steps: ParityStep[]) {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 1 });
  const initialSnapshot = JSON.parse(JSON.stringify(engine.snapshot()));
  for (const s of steps) {
    if (s.advanceClockMs) clock += s.advanceClockMs;
    if (s.cmd) engine.dispatch(s.cmd);
    if (s.advanceSec && s.advanceSec > 0) engine.advance(s.advanceSec);
  }
  const st = engine.getState();
  return {
    name,
    startClockMs: 1_760_000_000_000,
    initialSnapshot,
    steps,
    expected: {
      airfieldMode: st.airfieldMode,
      simClockSec: st.simClockSec,
      isPaused: st.isPaused,
      phantomsCount: st.phantoms.length,
      tasks: st.tasks.map(t => ({ id: t.id, status: t.status, priority: t.priority, closure: t.closure ?? '' })),
      deferredMel: st.deferredDefects.map(d => d.mel),
      workers: st.workers.slice(0, 3).map(w => ({ id: w.id, status: w.status })),
    },
  };
}

function buildFixtures() {
  return {
    source: 'ShiftEngine (src/engine/ShiftEngine.ts)',
    cases: [
      runScenario('vdnkh_phantom_and_semi_pause', [
        { cmd: { type: 'PLACE_PHANTOM', id: 'PH-1', x: 52, y: 38, aircraftType: 'Superjet 100' } },
        { cmd: { type: 'CREATE_CALL', task: {
          id: 'T-PAR-1', standId: 'PH-1', standLabel: 'PH-1', aircraftType: 'Superjet 100',
          categoryCode: 'B1', categoryLabel: 'B1', priority: 'URGENT', status: 'QUEUED',
          crew: [], arrivedCount: 0, maxEtaMinutes: 10, slaLimitMinutes: 15, withinSla: true,
          createdAt: '08:00:00', elapsedWorkSec: 0, targetWorkSec: 40,
        } } },
        { cmd: { type: 'SET_PAUSED', paused: true } },
        { advanceSec: 1.0 },
      ]),
      runScenario('gps_signal_loss_holds_stationary', [
        { cmd: { type: 'GPS_FIX', workerId: 'w-b1-01', x: 53, y: 37, accuracyM: 10, atMs: 1_760_000_000_000 } },
        { advanceClockMs: 35_000, advanceSec: 0.2 },
      ]),
    ],
  };
}

describe('command parity fixtures for Go engine', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('matches live ShiftEngine outputs', () => {
    const fresh = buildFixtures();
    if (UPDATE) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, JSON.stringify(fresh, null, 1) + '\n');
    }
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(fresh);
  });
});
