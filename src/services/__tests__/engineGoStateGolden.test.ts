/**
 * Golden-фикстура живого EngineState для порта на Go (engine-go/internal/engine).
 *
 * Снимает состояние детерминированного ShiftEngine после сценария aogDefect и
 * двадцати шагов времени — по нему Go-тест проверяет round-trip Restore без
 * расхождений в отдельных полях. Обновление фикстуры:
 *
 *   LINEOPS_UPDATE_GO=1 npx vitest run src/services/__tests__/engineGoStateGolden.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { resetWeatherOverrides } from '../../services/dijkstra';

const ROOT = path.resolve(__dirname, '../../..');
const FIXTURE = path.join(ROOT, 'engine-go/internal/engine/testdata/engine_state_golden.json');
const UPDATE = process.env.LINEOPS_UPDATE_GO === '1';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Те же часы, генератор и скорость, что в детерминированном прогоне ShiftEngine.test.ts */
function freshGolden() {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 5 });
  engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
  for (let i = 0; i < 20; i++) {
    clock += 500;
    engine.advance(0.5);
  }
  return {
    source: 'ShiftEngine.getState()/snapshot() (src/engine/ShiftEngine.ts)',
    snapshot: engine.snapshot(),
    state: JSON.parse(JSON.stringify(engine.getState()))
  };
}

const json = (v: unknown) => JSON.stringify(v, null, 1) + '\n';

describe('golden-фикстура EngineState для Go', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('фикстура в engine-go совпадает с живым состоянием движка', () => {
    const fresh = freshGolden();
    if (UPDATE) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, json(fresh));
    }
    expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(fresh);
  });
});
