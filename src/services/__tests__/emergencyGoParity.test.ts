/**
 * Golden-фикстура паритета ЧС (emergency) между TS ShiftEngine и Go internal/engine.
 *
 * Каждый кейс стартует с чистого детерминированного SVO-движка (simSpeed = 1,
 * фиксированные часы и mulberry(42)), проигрывает команды и тики, а на отмеченных
 * чекпоинтах снимает состояние ЧС, журнал, вызовы и всех сотрудников.
 *
 *   LINEOPS_UPDATE_GO=1 npx vitest run src/services/__tests__/emergencyGoParity.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { resetWeatherOverrides, setSvoClosedEdges } from '../../services/dijkstra';
import { buildCallTask } from '../../services/callFactory';
import { SVO_RUNWAY_MID_Y, SVO_STANDS } from '../../constants/index';
import type { EngineCommand } from '../../engine/types';
import type { Emergency, OtoTask } from '../../types';

const ROOT = path.resolve(__dirname, '../../..');
const FIXTURE = path.join(ROOT, 'engine-go/internal/engine/testdata/emergency_parity.json');
const UPDATE = process.env.LINEOPS_UPDATE_GO === '1';
const START_CLOCK_MS = 1_760_000_000_000;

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
  /** Снять expected после выполнения этого шага (в JSON не пишется) */
  checkpoint?: boolean;
}

interface RollSummary {
  workerId: string;
  workerName: string;
  shelterId: string;
  shelterLabel: string;
  state: string;
  phone: boolean;
  fromX: number;
  fromY: number;
  shelteredSimSec: number | null;
  ackSimSec: number | null;
}

function emergencySummary(e: Emergency) {
  return {
    id: e.id,
    kind: e.kind,
    label: e.label,
    reason: e.reason ?? '',
    zone: e.zone,
    declaredSimSec: e.declaredSimSec,
    allShelteredSimSec: e.allShelteredSimSec ?? null,
    clearedSimSec: e.clearedSimSec ?? null,
    heldTasks: e.heldTasks ?? 0,
    roll: e.roll.map((r): RollSummary => ({
      workerId: r.workerId,
      workerName: r.workerName,
      shelterId: r.shelterId,
      shelterLabel: r.shelterLabel,
      state: r.state,
      phone: r.phone,
      fromX: r.fromX,
      fromY: r.fromY,
      shelteredSimSec: r.shelteredSimSec ?? null,
      ackSimSec: r.ackSimSec ?? null,
    })),
  };
}

function captureCheckpoint(engine: ShiftEngine) {
  const st = engine.getState();
  return {
    airfieldMode: st.airfieldMode,
    simClockSec: st.simClockSec,
    emergency: st.emergency ? emergencySummary(st.emergency) : null,
    emergencyLog: st.emergencyLog.map(emergencySummary),
    tasks: st.tasks.map(t => ({
      id: t.id,
      status: t.status,
      emergencyHold: t.emergencyHold === true,
      emergencyPauseSec: t.emergencyPauseSec ?? 0,
    })),
    workers: st.workers.map(w => ({
      id: w.id,
      status: w.status,
      x: w.x,
      y: w.y,
      emergencyShelter: w.emergencyShelter ?? '',
      homingToBase: w.homingToBase === true,
      pathWaypoints: w.pathWaypoints?.length ?? 0,
      pathEndpoint: w.pathWaypoints?.length ? w.pathWaypoints[w.pathWaypoints.length - 1] : null,
      currentSegmentIndex: w.currentSegmentIndex ?? null,
    })),
  };
}

function runScenario(name: string, buildSteps: (engine: ShiftEngine) => ParityStep[]) {
  let clock = START_CLOCK_MS;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 1 });
  const initialSnapshot = JSON.parse(JSON.stringify(engine.snapshot()));
  const steps = buildSteps(engine);
  const expected: Array<ReturnType<typeof captureCheckpoint> & { afterStep: number }> = [];

  steps.forEach((s, i) => {
    if (s.advanceClockMs) clock += s.advanceClockMs;
    if (s.cmd) engine.dispatch(s.cmd);
    if (s.advanceSec && s.advanceSec > 0) engine.advance(s.advanceSec);
    if (s.checkpoint) expected.push({ afterStep: i + 1, ...captureCheckpoint(engine) });
  });

  return {
    name,
    startClockMs: START_CLOCK_MS,
    initialSnapshot,
    steps: steps.map(({ checkpoint: _checkpoint, ...step }) => step),
    expected,
  };
}

function callCommand(engine: ShiftEngine, standId: string, id: string, defectId = 'ATA32'): EngineCommand {
  const stand = engine.getStands().find(s => s.id === standId);
  if (!stand) throw new Error(`stand not found: ${standId}`);
  const task = buildCallTask({ id, stand, defectId } as never) as OtoTask | null;
  if (!task) throw new Error(`call not built: ${id}`);
  // buildCallTask берёт время из настенных часов; для фикстуры оно фиксированное
  return { type: 'CREATE_CALL', task: { ...task, createdAt: '08:00:00' } };
}

const north = SVO_STANDS.filter(s => s.y < SVO_RUNWAY_MID_Y);
const south = SVO_STANDS.filter(s => s.y >= SVO_RUNWAY_MID_Y);

function buildFixtures() {
  return {
    source: 'ShiftEngine emergency (src/engine/ShiftEngine.ts, src/services/emergency.ts)',
    cases: [
      runScenario('air_all_hold_shelter_ack_clear', engine => [
        { cmd: { type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } } },
        { cmd: callCommand(engine, north[3].id, 'E1') },
        { cmd: callCommand(engine, south[3].id, 'E2') },
        { advanceClockMs: 3000, advanceSec: 3 },
        { cmd: { type: 'SET_MANUAL_ACK', workerIds: ['w-b1-02'] } },
        { cmd: { type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'ALL' }, reason: 'Режим «Ковёр»' }, checkpoint: true },
        { cmd: callCommand(engine, north[5].id, 'E3') },
        { advanceClockMs: 5000, advanceSec: 5 },
        { advanceClockMs: 5000, advanceSec: 5 },
        { advanceClockMs: 5000, advanceSec: 5 },
        { advanceClockMs: 5000, advanceSec: 5 },
        { cmd: { type: 'EMERGENCY_ACK', workerId: 'w-b1-02', sheltered: true } },
        { advanceClockMs: 2000, advanceSec: 2, checkpoint: true },
        { cmd: { type: 'CLEAR_EMERGENCY' } },
        { advanceClockMs: 5000, advanceSec: 5, checkpoint: true },
      ]),
      runScenario('fire_circle_subset_and_shelter_exclusion', engine => [
        { cmd: { type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } } },
        { cmd: callCommand(engine, 'STAND_162A', 'F1') },
        { cmd: callCommand(engine, 'STAND_11E', 'F2') },
        { advanceClockMs: 3000, advanceSec: 3 },
        { cmd: { type: 'DECLARE_EMERGENCY', kind: 'FIRE', zone: { kind: 'CIRCLE', x: 38.53, y: 25.75, radiusM: 300 }, reason: 'Разлив топлива у ПТО-1' }, checkpoint: true },
        { cmd: callCommand(engine, 'STAND_162', 'F3') },
        { advanceClockMs: 5000, advanceSec: 5 },
        { advanceClockMs: 5000, advanceSec: 5 },
        { advanceClockMs: 5000, advanceSec: 5 },
        { advanceClockMs: 5000, advanceSec: 5, checkpoint: true },
        { cmd: { type: 'CLEAR_EMERGENCY' } },
        { advanceClockMs: 5000, advanceSec: 5, checkpoint: true },
      ]),
      runScenario('north_storm_subset', engine => [
        { cmd: { type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } } },
        { cmd: callCommand(engine, north[4].id, 'N1') },
        { cmd: callCommand(engine, south[4].id, 'S1') },
        { advanceClockMs: 3000, advanceSec: 3 },
        { cmd: { type: 'DECLARE_EMERGENCY', kind: 'STORM', zone: { kind: 'NORTH' }, reason: 'Шквал над северным комплексом' }, checkpoint: true },
        { advanceClockMs: 5000, advanceSec: 5 },
        { advanceClockMs: 5000, advanceSec: 5 },
        { advanceClockMs: 5000, advanceSec: 5, checkpoint: true },
        { cmd: { type: 'CLEAR_EMERGENCY' } },
        { advanceClockMs: 5000, advanceSec: 5, checkpoint: true },
      ]),
    ],
  };
}

const json = (v: unknown) => JSON.stringify(v, null, 1) + '\n';

describe('emergency parity fixtures for Go engine', () => {
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockImplementation(mulberry(7));
    setSvoClosedEdges([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetWeatherOverrides();
    setSvoClosedEdges([]);
  });

  it('matches live ShiftEngine emergency state at checkpoints', () => {
    const fresh = buildFixtures();
    if (UPDATE) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, json(fresh));
    }
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(fresh);
  });
});
