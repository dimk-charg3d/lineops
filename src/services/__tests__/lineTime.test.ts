import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  findWorkerActiveTask,
  findWorkerStand,
  formatAudioDuration,
  formatContactLabel,
  formatFileSize,
  loadChatArchive,
  saveChatArchive
} from '../lineTime';
import { OtoTask } from '../../types';
import { ArchivedChatSummary } from '../../types/chat';

describe('LineTime messenger logic', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear()
    });
  });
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

  it('formats worker with active task label properly', () => {
    const label = formatContactLabel({
      name: 'Иванов И.И.',
      role: 'ENGINEER',
      stand: '114',
      taskLabel: 'TASK-1042 (ст. 114)'
    });
    expect(label).toBe('Стоянка 114, Иванов И.И. [TASK-1042 (ст. 114)]');
  });

  it('finds worker active task and crew correctly', () => {
    const tasks: Partial<OtoTask>[] = [
      {
        id: 'TASK-101',
        standLabel: '104',
        tailNumber: 'RA-73001',
        defectLabel: 'Замена колеса',
        status: 'WORKING',
        crew: [
          { workerId: 'w-1', workerName: 'Иванов И.И.' } as any,
          { workerId: 'w-2', workerName: 'Петров П.П.' } as any
        ]
      },
      {
        id: 'TASK-102',
        standLabel: '202',
        tailNumber: 'RA-73002',
        status: 'COMPLETED',
        crew: [{ workerId: 'w-3', workerName: 'Сидоров С.С.' } as any]
      }
    ];

    const active = findWorkerActiveTask('w-1', tasks as OtoTask[]);
    expect(active).not.toBeNull();
    expect(active?.taskId).toBe('TASK-101');
    expect(active?.stand).toBe('104');
    expect(active?.tail).toBe('RA-73001');
    expect(active?.crew.length).toBe(2);

    // Completed task does not return active
    expect(findWorkerActiveTask('w-3', tasks as OtoTask[])).toBeNull();
  });

  it('saves and loads up to 100 archived chats', () => {
    const sample: ArchivedChatSummary[] = Array.from({ length: 120 }, (_, i) => ({
      id: `chat_${i}`,
      title: `Чат ${i}`,
      role: 'ENGINEER',
      timestamp: Date.now() - i * 1000,
      messageCount: 5
    }));

    saveChatArchive('test-room', sample);
    const loaded = loadChatArchive('test-room');
    expect(loaded.length).toBe(100);
    expect(loaded[0].id).toBe('chat_0');
  });
});
