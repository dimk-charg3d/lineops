/**
 * Данные ядра на Go (engine-go/) из этого репозитория: граф Шереметьево и эталонные ETA.
 *
 * Ядро на Go считает маршруты по тому же графу UUEE, что и TS (src/constants/svo/uuee.ts),
 * и сверяет свои ETA с ETA из calculateWorkerToStandEta (engine-go: go test ./...).
 * Этот тест следит, чтобы выгрузка не отстала от TS: поменялся граф или расчёт ETA —
 * тест падает, пока данные не пересобраны:
 *
 *   LINEOPS_UPDATE_GO=1 npx vitest run src/services/__tests__/engineGoParity.test.ts
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SVO_EDGE_DEFS, SVO_FACILITY_DEFS, SVO_NODE_DEFS } from '../../constants/svo/uuee';
import { calculateWorkerToStandEta, getWeatherSpeeds, restoreWeatherSpeeds } from '../dijkstra';
import { configureVehiclePool, restoreVehiclePool, snapshotVehiclePool } from '../vehiclePool';
import { WEATHER_PROFILES } from '../../core/weather';
import type { Stand, WeatherMode, Worker } from '../../types';

const ROOT = path.resolve(__dirname, '../../..');
const GRAPH_FILE = path.join(ROOT, 'engine-go/pkg/core/data/uuee.json');
const ETA_FILE = path.join(ROOT, 'engine-go/pkg/core/testdata/eta_parity.json');
const UPDATE = process.env.LINEOPS_UPDATE_GO === '1';

const graph = () => ({
  source: 'src/constants/svo/uuee.ts',
  nodes: SVO_NODE_DEFS,
  facilities: SVO_FACILITY_DEFS,
  edges: SVO_EDGE_DEFS
});

/** Детерминированный генератор: одни и те же точки при каждом прогоне */
const lcg = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

function etaCases() {
  const rnd = lcg(20261029);
  const stands = SVO_NODE_DEFS.filter(n => n.type === 'STAND');
  const xs = SVO_NODE_DEFS.map(n => n.x), ys = SVO_NODE_DEFS.map(n => n.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const weathers: WeatherMode[] = ['CLEAR', 'ICE'];
  const saved = { speeds: getWeatherSpeeds(), pool: snapshotVehiclePool() };
  // В каждом автопарке есть свободная машина — так же считает ядро на Go
  const parkings = SVO_FACILITY_DEFS.filter(f => f.type === 'PARKING');
  configureVehiclePool(parkings.map(p => ({ id: p.id, label: p.code, x: p.x, y: p.y })), parkings.length * 4);
  const cases: { x: number; y: number; standId: string; vehicle: boolean; weather: WeatherMode; eta: number; distanceMeters: number; viaParkingId?: string }[] = [];
  try {
    for (const weather of weathers) {
      const w = WEATHER_PROFILES[weather];
      restoreWeatherSpeeds({ pedestrianKmH: w.pedestrianKmH, vehicleKmH: w.vehicleKmH, tunnelVehicleKmH: w.tunnelVehicleKmH });
      for (let i = 0; i < 60; i++) {
        const x = Math.round((x0 + rnd() * (x1 - x0)) * 100) / 100;
        const y = Math.round((y0 + rnd() * (y1 - y0)) * 100) / 100;
        const s = stands[Math.floor(rnd() * stands.length)];
        const stand = { id: s.id, x: s.x, y: s.y } as Stand;
        for (const vehicle of [false, true]) {
          const worker = { id: 'W', name: 'W', categoryCode: 'B1', x, y, baseId: 'PTO_1', vehicle: vehicle ? 'APRON_VEHICLE' : 'WALK' } as unknown as Worker;
          const m = calculateWorkerToStandEta(worker, stand);
          cases.push({ x, y, standId: s.id, vehicle, weather, eta: m.etaMinutes, distanceMeters: m.distanceMeters, ...(m.viaParkingId ? { viaParkingId: m.viaParkingId } : {}) });
        }
      }
    }
  } finally {
    restoreWeatherSpeeds(saved.speeds);
    restoreVehiclePool(saved.pool);
  }
  return { source: 'calculateWorkerToStandEta (src/services/dijkstra.ts)', cases };
}

const json = (v: unknown) => JSON.stringify(v, null, 1) + '\n';

describe('данные ядра на Go', () => {
  it('граф Шереметьево в engine-go совпадает с src/constants/svo/uuee.ts', () => {
    if (UPDATE) fs.writeFileSync(GRAPH_FILE, json(graph()));
    expect(fs.readFileSync(GRAPH_FILE, 'utf8').replace(/\r\n/g, '\n')).toBe(json(graph()).replace(/\r\n/g, '\n'));
  });

  it('эталонные ETA для сверки ядра на Go совпадают с расчётом TS', () => {
    const fresh = etaCases();
    if (UPDATE) fs.writeFileSync(ETA_FILE, json(fresh));
    expect(JSON.parse(fs.readFileSync(ETA_FILE, 'utf8'))).toEqual(fresh);
  });
});
