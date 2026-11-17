import { describe, it, expect } from 'vitest';
import { findWorkerStand, formatContactLabel, formatFileSize, formatAudioDuration } from '../lineTime';
import { OtoTask } from '../../types';

describe('LineTime messenger logic', () => {
  it('formats worker on stand with stand number and name', () => {
    const label = formatContactLabel({
      name: 'Иванов И.И.',
      role: 'ENGINEER',
      stand: '114'
    });
    expect(label).toBe('Стоянка 114, Иванов И.И.');
  });

  it('formats worker without active order with name only', () => {
    const label = formatContactLabel({
      name: 'Иванов И.И.',
      role: 'ENGINEER',
      stand: null
    });
    expect(label).toBe('Иванов И.И.');
  });

  it('formats pilot with stand and tail number', () => {
    const label = formatContactLabel({
      name: 'Пилот',
      role: 'PILOT',
      stand: '104',
      tail: 'RA-73001'
    });
    expect(label).toBe('Стоянка 104 [RA-73001] · Пилот');
  });

  it('formats pilot with tail number only', () => {
    const label = formatContactLabel({
      name: 'Пилот',
      role: 'PILOT',
      stand: null,
      tail: 'RA-73001'
    });
    expect(label).toBe('[RA-73001] · Пилот');
  });

  it('formats dispatcher and shift lead', () => {
    expect(formatContactLabel({ name: 'Петров П.П.', role: 'DISPATCHER' })).toBe('Петров П.П.');
    expect(formatContactLabel({ name: '', role: 'DISPATCHER' })).toBe('Диспетчерская ОТО');
    expect(formatContactLabel({ name: '', role: 'SHIFT_LEAD' })).toBe('Начальник смены');
  });

  it('finds worker stand from active shift tasks', () => {
    const tasks: Partial<OtoTask>[] = [
      {
        id: 'TASK-1',
        standLabel: '114',
        tailNumber: 'RA-73001',
        status: 'WORKING',
        crew: [{ workerId: 'w-1', workerName: 'Иванов И.И.' } as any]
      },
      {
        id: 'TASK-2',
        standLabel: '202',
        tailNumber: 'RA-73002',
        status: 'COMPLETED',
        crew: [{ workerId: 'w-2', workerName: 'Сидоров С.С.' } as any]
      }
    ];

    expect(findWorkerStand('w-1', tasks as OtoTask[])).toEqual({
      stand: '114',
      tail: 'RA-73001'
    });

    // Completed task should not bind worker to stand
    expect(findWorkerStand('w-2', tasks as OtoTask[])).toBeNull();

    // Unknown worker
    expect(findWorkerStand('w-3', tasks as OtoTask[])).toBeNull();
  });

  it('formats file sizes properly', () => {
    expect(formatFileSize(0)).toBe('0 Б');
    expect(formatFileSize(512)).toBe('512 Б');
    expect(formatFileSize(1024)).toBe('1 КБ');
    expect(formatFileSize(2048 * 1024)).toBe('2.0 МБ');
  });

  it('formats audio duration properly', () => {
    expect(formatAudioDuration(0)).toBe('0:00');
    expect(formatAudioDuration(5)).toBe('0:05');
    expect(formatAudioDuration(65)).toBe('1:05');
    expect(formatAudioDuration(130)).toBe('2:10');
  });
});
