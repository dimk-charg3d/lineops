import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  findWorkerActiveTask,
  findWorkerStand,
  formatAudioDuration,
  formatContactLabel,
  formatFileSize,
  getStandChatId,
  isChatActive,
  isImageFile,
  isVideoFile,
  loadChatArchive,
  parseStandChatId,
  saveChatArchive
} from '../lineTime';
import { OtoTask } from '../../types';
import { ArchivedChatSummary, ChatMessage } from '../../types/chat';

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

  it('detects image and video files correctly', () => {
    expect(isImageFile('data:image/png;base64,abc', 'file.bin')).toBe(true);
    expect(isImageFile(undefined, 'Screenshot_20261117-204107.png')).toBe(true);
    expect(isImageFile(undefined, 'photo.JPG')).toBe(true);
    expect(isImageFile(undefined, 'document.pdf')).toBe(false);

    expect(isVideoFile('data:video/mp4;base64,abc', 'file.bin')).toBe(true);
    expect(isVideoFile(undefined, 'recording.mp4')).toBe(true);
    expect(isVideoFile(undefined, 'recording.webm')).toBe(true);
    expect(isVideoFile(undefined, 'photo.png')).toBe(false);
  });

  it('generates and parses stand chat ids correctly', () => {
    const id = getStandChatId('114', 'w-b1-01');
    expect(id).toBe('stand_114_w-b1-01');

    const parsed = parseStandChatId(id);
    expect(parsed).toEqual({ stand: '114', workerId: 'w-b1-01' });

    expect(parseStandChatId('invalid_id')).toBeNull();
  });

  it('checks 7-day chat activity window correctly', () => {
    const now = 1_000_000_000_000;
    const sixDaysAgo = now - (6 * 24 * 60 * 60 * 1000);
    const eightDaysAgo = now - (8 * 24 * 60 * 60 * 1000);

    // Currently assigned is always active
    expect(isChatActive(eightDaysAgo, true, now)).toBe(true);

    // Within 7 days is active
    expect(isChatActive(sixDaysAgo, false, now)).toBe(true);

    // Older than 7 days is not active (moves to archive)
    expect(isChatActive(eightDaysAgo, false, now)).toBe(false);
  });

  it('correctly associates dispatcher messages with desk dialog for engineer', () => {
    const engineerId = 'w-b1-01';
    const messages: Partial<ChatMessage>[] = [
      {
        id: 'msg_1',
        room: 'local',
        senderId: engineerId,
        senderName: 'Иванов И.И.',
        senderRole: 'ENGINEER',
        recipientId: 'desk',
        text: 'Задержка по вызову',
        timestamp: 1000,
        read: true
      },
      {
        id: 'msg_2',
        room: 'local',
        senderId: 'op_12345',
        senderName: 'Петров П.П.',
        senderRole: 'DISPATCHER',
        recipientId: engineerId,
        text: 'Принято, отправляем подкрепление',
        timestamp: 2000,
        read: false
      }
    ];

    // Проверка условий фильтрации для activeContactId === 'desk' со стороны инженера
    const deskMessagesForEngineer = messages.filter(m => {
      const isFromDeskToMe = (m.recipientId === engineerId) && (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD' || m.senderId === 'desk' || (m.senderId?.startsWith('op_') ?? false));
      const isFromMeToDesk = (m.senderId === engineerId) && (m.recipientId === 'desk');
      const isDirectDesk = (m.senderId === 'desk' && m.recipientId === engineerId) || (m.senderId === engineerId && m.recipientId === 'desk');
      return isFromDeskToMe || isFromMeToDesk || isDirectDesk;
    });

    expect(deskMessagesForEngineer).toHaveLength(2);
    expect(deskMessagesForEngineer[0].text).toBe('Задержка по вызову');
    expect(deskMessagesForEngineer[1].text).toBe('Принято, отправляем подкрепление');
  });

  describe('Message types and channels verification', () => {
    it('handles photo message correctly', () => {
      const photoMsg: ChatMessage = {
        id: 'msg_photo_1',
        room: 'K7Q2',
        senderId: 'w-b1-01',
        senderName: 'Иванов И.И.',
        senderRole: 'ENGINEER',
        recipientId: 'desk',
        text: 'Фото повреждения обшивки',
        photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        fileName: 'damage_flange.jpg',
        timestamp: Date.now()
      };
      expect(photoMsg.photoUrl).toBeDefined();
      expect(isImageFile(photoMsg.photoUrl ?? undefined, photoMsg.fileName ?? undefined)).toBe(true);
      expect(isVideoFile(photoMsg.photoUrl ?? undefined, photoMsg.fileName ?? undefined)).toBe(false);
    });

    it('handles video message correctly', () => {
      const videoMsg: ChatMessage = {
        id: 'msg_video_1',
        room: 'K7Q2',
        senderId: 'w-b1-01',
        senderName: 'Иванов И.И.',
        senderRole: 'ENGINEER',
        recipientId: 'desk',
        text: 'Видео фиксация утечки гидрожидкости',
        videoUrl: 'https://cdn.example.com/lineops/video/leak.mp4',
        fileName: 'leak_check.mp4',
        timestamp: Date.now()
      };
      expect(videoMsg.videoUrl).toBeDefined();
      expect(isVideoFile(videoMsg.videoUrl ?? undefined, videoMsg.fileName ?? undefined)).toBe(true);
      expect(isImageFile(videoMsg.videoUrl ?? undefined, videoMsg.fileName ?? undefined)).toBe(false);
    });

    it('handles audio voice message and duration formatting', () => {
      const audioMsg: ChatMessage = {
        id: 'msg_audio_1',
        room: 'K7Q2',
        senderId: 'w-b1-01',
        senderName: 'Иванов И.И.',
        senderRole: 'ENGINEER',
        recipientId: 'all',
        text: 'Доложил по рации',
        audioUrl: 'data:audio/webm;base64,GkXfo59ChoEBQveBAU',
        audioDuration: 34,
        transcription: 'Стоянка 114, буксир прибыл на место',
        timestamp: Date.now()
      };
      expect(audioMsg.audioUrl).toBeDefined();
      expect(audioMsg.audioDuration).toBe(34);
      expect(formatAudioDuration(audioMsg.audioDuration!)).toBe('0:34');
      expect(audioMsg.transcription).toContain('Стоянка 114');
    });

    it('handles document / file attachment with size formatting', () => {
      const docMsg: ChatMessage = {
        id: 'msg_doc_1',
        room: 'K7Q2',
        senderId: 'desk',
        senderName: 'Диспетчер',
        senderRole: 'DISPATCHER',
        recipientId: 'w-b1-01',
        text: 'Техкарта обслуживания ВС',
        fileUrl: 'blob:https://charg3d.ru/1234-abcd',
        fileName: 'Maintenance_Manual_B737.pdf',
        fileSize: 4500 * 1024,
        timestamp: Date.now()
      };
      expect(docMsg.fileUrl).toBeDefined();
      expect(isImageFile(docMsg.fileUrl ?? undefined, docMsg.fileName ?? undefined)).toBe(false);
      expect(isVideoFile(docMsg.fileUrl ?? undefined, docMsg.fileName ?? undefined)).toBe(false);
      expect(formatFileSize(docMsg.fileSize!)).toBe('4.4 МБ');
    });

    it('handles message reactions properly', () => {
      const msg: ChatMessage = {
        id: 'msg_react_1',
        room: 'K7Q2',
        senderId: 'desk',
        senderName: 'Диспетчер',
        senderRole: 'DISPATCHER',
        recipientId: 'all',
        text: 'Внимание, борт RA-73001 готов к осмотру',
        timestamp: Date.now(),
        reactions: {
          '👍': ['w-b1-01', 'w-b1-02'],
          '🚨': ['w-b1-03']
        }
      };
      expect(msg.reactions?.['👍']).toContain('w-b1-01');
      expect(msg.reactions?.['👍']).toHaveLength(2);
      expect(msg.reactions?.['🚨']).toHaveLength(1);
    });

    it('correctly filters all message channels for engineer', () => {
      const engineerId = 'w-b1-01';
      const standChatId = 'stand_114_w-b1-01';
      const allMessages: ChatMessage[] = [
        {
          id: 'm1',
          room: 'K7Q2',
          senderId: 'op_1',
          senderName: 'Диспетчер',
          senderRole: 'DISPATCHER',
          recipientId: 'all',
          text: 'Общий эфир: смена открыта',
          timestamp: 100
        },
        {
          id: 'm2',
          room: 'K7Q2',
          senderId: 'op_1',
          senderName: 'Диспетчер',
          senderRole: 'DISPATCHER',
          recipientId: engineerId,
          text: 'Личное: прибудь на ст. 114',
          timestamp: 200
        },
        {
          id: 'm3',
          room: 'K7Q2',
          senderId: engineerId,
          senderName: 'Иванов И.И.',
          senderRole: 'ENGINEER',
          recipientId: 'desk',
          text: 'Личное диспетчеру: на месте',
          timestamp: 300
        },
        {
          id: 'm4',
          room: 'K7Q2',
          senderId: 'w-b1-02',
          senderName: 'Петров П.П.',
          senderRole: 'ENGINEER',
          recipientId: standChatId,
          text: 'Бригада ст. 114: начинаем заправку',
          timestamp: 400
        },
        {
          id: 'm_other_room',
          room: 'OLD_ROOM',
          senderId: 'op_1',
          senderName: 'Диспетчер',
          senderRole: 'DISPATCHER',
          recipientId: 'all',
          text: 'Старое сообщение из прошлой смены',
          timestamp: 50
        }
      ];

      // 1. Изоляция по комнате K7Q2
      const roomMessages = allMessages.filter(m => m.room === 'K7Q2');
      expect(roomMessages).toHaveLength(4);
      expect(roomMessages.some(m => m.id === 'm_other_room')).toBe(false);

      // 2. Общий эфир
      const broadcastMessages = roomMessages.filter(m => m.recipientId === 'all');
      expect(broadcastMessages).toHaveLength(1);
      expect(broadcastMessages[0].text).toContain('Общий эфир');

      // 3. Личный чат с диспетчерской
      const deskMessages = roomMessages.filter(m => {
        const isFromDeskToMe = (m.recipientId === engineerId) && (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD' || m.senderId === 'desk' || (m.senderId?.startsWith('op_') ?? false));
        const isFromMeToDesk = (m.senderId === engineerId) && (m.recipientId === 'desk');
        const isDirectDesk = (m.senderId === 'desk' && m.recipientId === engineerId) || (m.senderId === engineerId && m.recipientId === 'desk');
        return isFromDeskToMe || isFromMeToDesk || isDirectDesk;
      });
      expect(deskMessages).toHaveLength(2);

      // 4. Чат бригады / стоянки
      const brigadeMessages = roomMessages.filter(m => m.recipientId === standChatId);
      expect(brigadeMessages).toHaveLength(1);
      expect(brigadeMessages[0].text).toContain('Бригада ст. 114');
    });
  });
});
