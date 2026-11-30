/**
 * Дифференциальный тест дефолтного снимка Go-сервера и живого TS-ядра.
 *
 * Go хранит дефолтный снимок в engine-go/internal/httpapi/testdata, отдаёт его
 * через engine.Restore в state-кадре WebSocket, а фронт на каждый state вызывает
 * ShiftEngine.restore(...) и restoreVehiclePool(state.vehiclePool)
 * (src/hooks/useSimulationEngine.ts:110). Проверяем именно этот путь.
 *
 * Обновление снимка из живого движка:
 *   LINEOPS_UPDATE_GO=1 npx vitest run src/services/__tests__/goDefaultSnapshot.test.ts
 * Обновление Go-фикстуры состояния (после изменения DefaultSnapshot):
 *   LINEOPS_UPDATE_GO=1 go test -run TestDefaultSnapshotFixture ./internal/httpapi/...
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { resetWeatherOverrides } from '../dijkstra';
import { activateRegulation, getRegulation } from '../regulation';
import { restoreVehiclePool, snapshotVehiclePool } from '../vehiclePool';

const ROOT = path.resolve(__dirname, '../../..');
const SNAPSHOT = path.join(ROOT, 'engine-go/internal/httpapi/testdata/default_snapshot.json');
const STATE = path.join(ROOT, 'engine-go/internal/httpapi/testdata/default_state.json');
const UPDATE = process.env.LINEOPS_UPDATE_GO === '1';

type VehicleParking = Parameters<typeof restoreVehiclePool>[0][number];
type DefaultState = {
  vehiclePool: VehicleParking[];
  regulation: { slaMinutes: number };
  faultCatalog: { overrides: Record<string, unknown>; custom: unknown[] };
};

describe('дефолтный снимок Go ↔ живое TS-ядро', () => {
  let savedPool: VehicleParking[];
  let savedRegulation: ReturnType<typeof getRegulation>;

  beforeEach(() => {
    savedPool = snapshotVehiclePool();
    savedRegulation = getRegulation();
  });
  afterEach(() => {
    restoreVehiclePool(savedPool);
    activateRegulation(savedRegulation);
    resetWeatherOverrides();
  });

  it('источник снимка — живой ShiftEngine (обновление фикстуры)', () => {
    if (!UPDATE) return;
    const engine = new ShiftEngine({ airfieldMode: 'VDNKH', now: () => 0, rand: () => 0.5 });
    fs.writeFileSync(SNAPSHOT, JSON.stringify(engine.snapshot(), null, 2) + '\n');
  });

  it('Go-emitted default state восстанавливается без исключения', () => {
    const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
    const state = JSON.parse(fs.readFileSync(STATE, 'utf8')) as DefaultState;

    // Именно этот вызов падал на старом дефолте: state.vehiclePool === null.
    expect(() => restoreVehiclePool(state.vehiclePool)).not.toThrow();
    expect(Array.isArray(state.vehiclePool)).toBe(true);
    expect(state.regulation.slaMinutes).toBeGreaterThan(0);
    expect(state.faultCatalog.overrides).toBeTypeOf('object');
    expect(Array.isArray(state.faultCatalog.custom)).toBe(true);

    expect(() => {
      const restored = ShiftEngine.restore(snapshot);
      expect(Array.isArray(restored.getState().vehiclePool)).toBe(true);
    }).not.toThrow();
  });
});
