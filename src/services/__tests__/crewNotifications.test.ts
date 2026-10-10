import { describe, it, expect } from 'vitest';
import { OtoTask, TaskCrewMember } from '../../types';
import { diffCrewNotifications, applyAutoAck, buildMessageText, autoAckDelaySec, AUTO_ACK_MIN_SEC, AUTO_ACK_MAX_SEC } from '../crewNotifications';

const member = (id: string, eta = 4.5): TaskCrewMember => ({
  workerId: id,
  workerName: `Инженер ${id}`,
  categoryCode: 'B1',
  startLocationText: 'ПТО-1',
  distanceMeters: 820,
  vehicle: 'APRON_VEHICLE',
  vehicleLabel: '🚗 Спецавтомобиль ПТО',
  etaMinutes: eta,
  waypoints: [{ x: 10, y: 10 }, { x: 20, y: 20 }]
});

const task = (id: string, status: OtoTask['status'], crew: TaskCrewMember[]): OtoTask => ({
  id,
  standId: 'STAND_B12',
  standLabel: 'Стоянка B12',
  aircraftType: 'Airbus A320-200 (Рейс SU-1024)',
  categoryCode: 'B1',
  categoryLabel: 'ATA 32',
  defectLabel: 'Шасси и тормоза',
  priority: 'URGENT',
  status,
  crew,
  arrivedCount: 0,
  maxEtaMinutes: 4.5,
  slaLimitMinutes: 15,
  withinSla: true,
  createdAt: '10:00',
  elapsedWorkSec: 0,
  targetWorkSec: 40
});

describe('Уведомления сотрудникам о вызове', () => {
  it('создает уведомление каждому члену бригады при назначении', () => {
    const prev = [task('T1', 'QUEUED', [])];
    const next = [task('T1', 'DISPATCHED', [member('W1'), member('W2')])];
    const d = diffCrewNotifications(prev, next, [], 100);
    expect(d.notifications).toHaveLength(2);
    expect(d.notifiedWorkerIds).toEqual(['W1', 'W2']);
    expect(d.notifications.every(n => n.status === 'SENT' && n.sentAtSimSec === 100)).toBe(true);
    expect(d.notifications[0].standLabel).toBe('B12');
  });

  it('не дублирует уведомление, пока состав бригады не меняется', () => {
    const next = [task('T1', 'DISPATCHED', [member('W1')])];
    const first = diffCrewNotifications([task('T1', 'QUEUED', [])], next, [], 100);
    const second = diffCrewNotifications(next, next, first.notifications, 105);
    expect(second.notifications).toBe(first.notifications);
    expect(second.notifiedWorkerIds).toHaveLength(0);
  });

  it('при замене сотрудника отменяет старое уведомление и отправляет новое', () => {
    const before = [task('T1', 'DISPATCHED', [member('W1')])];
    const log = diffCrewNotifications([task('T1', 'QUEUED', [])], before, [], 100).notifications;
    const after = [task('T1', 'DISPATCHED', [member('W2')])];
    const d = diffCrewNotifications(before, after, log, 130);
    expect(d.notifications.find(n => n.workerId === 'W1')?.status).toBe('CANCELLED');
    expect(d.notifications.find(n => n.workerId === 'W2')?.status).toBe('SENT');
    expect(d.cancelledWorkerIds).toEqual(['W1']);
  });

  it('отменяет уведомления, если задачу сняли целиком', () => {
    const before = [task('T1', 'DISPATCHED', [member('W1')])];
    const log = diffCrewNotifications([], before, [], 10).notifications;
    const d = diffCrewNotifications(before, [], log, 20);
    expect(d.notifications[0].status).toBe('CANCELLED');
  });

  it('завершение работ не отменяет принятое уведомление', () => {
    const before = [task('T1', 'WORKING', [member('W1')])];
    const log = diffCrewNotifications([], before, [], 10).notifications.map(n => ({ ...n, status: 'ACCEPTED' as const }));
    const d = diffCrewNotifications(before, [task('T1', 'COMPLETED', [member('W1')])], log, 60);
    expect(d.notifications[0].status).toBe('ACCEPTED');
  });

  it('автоподтверждение срабатывает по времени и пропускает сотрудника с ручным ответом', () => {
    const log = diffCrewNotifications([], [task('T1', 'DISPATCHED', [member('W1'), member('W2')])], [], 0).notifications;
    const early = applyAutoAck(log, AUTO_ACK_MIN_SEC - 1, null);
    expect(early.acceptedWorkerIds).toHaveLength(0);
    const late = applyAutoAck(log, AUTO_ACK_MAX_SEC + 1, 'W2');
    expect(late.acceptedWorkerIds).toEqual(['W1']);
    expect(late.notifications.find(n => n.workerId === 'W2')?.status).toBe('SENT');
  });

  it('задержка автоподтверждения детерминирована и лежит в заданных границах', () => {
    const a = autoAckDelaySec('T1', 'W1');
    expect(a).toBe(autoAckDelaySec('T1', 'W1'));
    expect(a).toBeGreaterThanOrEqual(AUTO_ACK_MIN_SEC);
    expect(a).toBeLessThanOrEqual(AUTO_ACK_MAX_SEC);
  });

  it('текст сообщения содержит стоянку, борт, неисправность, время и способ перемещения', () => {
    const n = diffCrewNotifications([], [task('T1', 'DISPATCHED', [member('W1')])], [], 0).notifications[0];
    const text = buildMessageText(n);
    expect(text).toContain('стоянка B12');
    expect(text).toContain('Airbus A320-200');
    expect(text).not.toContain('Рейс');
    expect(text).toContain('Шасси и тормоза');
    expect(text).toContain('4.5 мин');
    expect(text).toContain('820 м');
    expect(text).toContain('спецавтомобиль пто');
    expect(text).toContain('15 мин');
  });
});
