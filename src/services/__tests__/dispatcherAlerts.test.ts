import { describe, it, expect } from 'vitest';
import { detectDispatcherAlerts } from '../dispatcherAlerts';
import type { OtoTask, Worker, Stand } from '../../types';

describe('detectDispatcherAlerts (критерий 6.2.1)', () => {
  const baseStand: Stand = {
    id: 'MS-04',
    label: 'MS-04',
    complex: 'NORTH',
    aircraftType: 'Superjet 100',
    x: 50,
    y: 50,
    flightNumber: 'SU-1984'
  };

  const baseWorker: Worker = {
    id: 'w1',
    name: 'Иванов И.И.',
    category: 'ENGINES_AIRFRAME',
    categoryCode: 'B1',
    status: 'FREE_STATIONARY',
    baseId: 'DUTY_MAIN',
    x: 10,
    y: 10,
    vehicle: 'WALK'
  };

  it('выявляет рассогласование данных рейса и борта на стоянке', () => {
    const task: Partial<OtoTask> = {
      id: 'TASK-101',
      standId: 'MS-04',
      standLabel: 'MS-04',
      flight: 'SU-1492', // отличается от SU-1984
      status: 'QUEUED',
      priority: 'ROUTINE',
      crew: []
    };

    const alerts = detectDispatcherAlerts([task as OtoTask], [baseWorker], [baseStand], 100);
    const flightAlert = alerts.find(a => a.type === 'DISCREPANCY_FLIGHT_STAND');
    expect(flightAlert).toBeDefined();
    expect(flightAlert?.category).toBe('DISCREPANCY');
    expect(flightAlert?.spokenPrompt).toContain('рассогласование данных');
  });

  it('выявляет аномалию процесса: отклонение от маршрута более 50 метров', () => {
    const deviatingWorker: Worker = {
      ...baseWorker,
      status: 'IN_TRANSIT',
      currentTaskId: 'TASK-102',
      routeDeviationMeters: 65
    };

    const alerts = detectDispatcherAlerts([], [deviatingWorker], [baseStand], 100);
    const devAlert = alerts.find(a => a.type === 'ANOMALY_ROUTE_DEVIATION');
    expect(devAlert).toBeDefined();
    expect(devAlert?.category).toBe('ANOMALY');
    expect(devAlert?.spokenPrompt).toContain('сошёл с маршрута');
  });

  it('выявляет рассогласование телеметрии: потерю GPS-сигнала в пути', () => {
    const lostGpsWorker: Worker = {
      ...baseWorker,
      status: 'IN_TRANSIT',
      currentTaskId: 'TASK-103',
      gpsState: 'LOST'
    };

    const alerts = detectDispatcherAlerts([], [lostGpsWorker], [baseStand], 100);
    const gpsAlert = alerts.find(a => a.type === 'DISCREPANCY_TELEMETRY_GPS');
    expect(gpsAlert).toBeDefined();
    expect(gpsAlert?.category).toBe('DISCREPANCY');
    expect(gpsAlert?.badge).toBe('РАССОГЛАСОВАНИЕ ТЕЛЕМЕТРИИ');
  });

  it('выявляет аномалию: AOG в очереди без назначенных исполнителей', () => {
    const aogTask: Partial<OtoTask> = {
      id: 'TASK-AOG',
      standId: 'MS-04',
      standLabel: 'MS-04',
      priority: 'AOG',
      status: 'QUEUED',
      crew: []
    };

    const alerts = detectDispatcherAlerts([aogTask as OtoTask], [baseWorker], [baseStand], 100);
    const aogAlert = alerts.find(a => a.type === 'ANOMALY_UNASSIGNED_HIGH_PRIORITY');
    expect(aogAlert).toBeDefined();
    expect(aogAlert?.category).toBe('ANOMALY');
  });
});
