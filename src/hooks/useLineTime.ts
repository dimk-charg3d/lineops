import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArchivedChatSummary,
  ChatAttachmentPayload,
  ChatContact,
  ChatMessage,
  ChatRole
} from '../types/chat';
import { OtoTask, Worker } from '../types';
import {
  findWorkerActiveTask,
  findWorkerStand,
  formatContactLabel,
  loadChatArchive,
  loadChatHistory,
  openChatBroadcast,
  saveChatArchive,
  saveChatHistory
} from '../services/lineTime';
import { ServerLink } from '../services/serverLink';
import { playNotificationChime } from '../services/alarmSound';

export interface UseLineTimeOptions {
  room: string;
  currentUser: {
    id: string;
    name: string;
    role: ChatRole;
    stand?: string | null;
    tail?: string | null;
  };
  shiftWorkers?: Worker[];
  shiftTasks?: OtoTask[];
  onlineEngineers?: string[];
  onlineDesks?: { login: string; role: string }[];
  serverLink?: ServerLink | null;
}

export function useLineTime(opts: UseLineTimeOptions) {
  const {
    room,
    currentUser,
    shiftWorkers = [],
    shiftTasks = [],
    onlineEngineers = [],
    onlineDesks = [],
    serverLink
  } = opts;

  const [messages, setMessages] = useState<ChatMessage[]>(() => loadChatHistory(room));
  const [activeContactId, setActiveContactId] = useState<string | null>('all');
  const broadcastRef = useRef<BroadcastChannel | null>(null);

  // Синхронизация с BroadcastChannel
  useEffect(() => {
    const bc = openChatBroadcast(room);
    broadcastRef.current = bc;
    if (!bc) return;

    bc.onmessage = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || typeof data !== 'object') return;
      if (data.t === 'chat_msg' && data.message) {
        const msg = data.message as ChatMessage;
        if (msg.senderId !== currentUser.id) {
          playNotificationChime();
        }
        setMessages(prev => {
          if (prev.some(m => m.id === msg.id)) return prev;
          const next = [...prev, msg];
          saveChatHistory(room, next);
          return next;
        });
      }
    };

    return () => {
      bc.close();
      broadcastRef.current = null;
    };
  }, [room]);

  // Запрос истории чата с сервера
  const requestHistory = useCallback(() => {
    if (serverLink) {
      serverLink.send({ t: 'chat_history' });
    }
  }, [serverLink]);

  // Обработка сообщений с сервера WebSocket (если подключен)
  useEffect(() => {
    if (!serverLink) return;
    requestHistory();
    // Периодическая досинхронизация при восстановлении соединения после обрывов связи
    const interval = setInterval(() => {
      if (serverLink && (serverLink.status === 'open' || serverLink.status === 'connecting')) {
        serverLink.send({ t: 'chat_history' });
      }
    }, 10_000);
    return () => clearInterval(interval);
  }, [serverLink, room, requestHistory]);

  // Приём сообщений извне (вызывается из ServerLink onMessage)
  const handleIncomingServerMessage = useCallback((raw: Record<string, unknown>) => {
    if (raw.t === 'chat_msg' && raw.message && typeof raw.message === 'object') {
      const msg = raw.message as ChatMessage;
      if (msg.senderId !== currentUser.id) {
        playNotificationChime();
      }
      setMessages(prev => {
        if (prev.some(m => m.id === msg.id)) return prev;
        const next = [...prev, msg];
        saveChatHistory(room, next);
        return next;
      });
    } else if (raw.t === 'chat_history' && Array.isArray(raw.messages)) {
      setMessages(prev => {
        const byId = new Map<string, ChatMessage>();
        prev.forEach(m => byId.set(m.id, m));
        (raw.messages as ChatMessage[]).forEach(m => {
          if (m && m.id) byId.set(m.id, m);
        });
        const combined = Array.from(byId.values()).sort((a, b) => a.timestamp - b.timestamp);
        saveChatHistory(room, combined);
        return combined;
      });
    }
  }, [room]);

  // Отправка сообщения
  const sendMessage = useCallback((
    recipientId: string,
    text: string,
    attachments?: ChatAttachmentPayload | string | null
  ) => {
    let photoUrl: string | null = null;
    let videoUrl: string | null = null;
    let fileUrl: string | null = null;
    let fileName: string | null = null;
    let fileSize: number | null = null;
    let audioUrl: string | null = null;
    let audioDuration: number | null = null;
    let transcription: string | null = null;

    if (typeof attachments === 'string') {
      photoUrl = attachments;
    } else if (attachments && typeof attachments === 'object') {
      photoUrl = attachments.photoUrl ?? null;
      videoUrl = attachments.videoUrl ?? null;
      fileUrl = attachments.fileUrl ?? null;
      fileName = attachments.fileName ?? null;
      fileSize = attachments.fileSize ?? null;
      audioUrl = attachments.audioUrl ?? null;
      audioDuration = attachments.audioDuration ?? null;
      transcription = attachments.transcription ?? null;
    }

    const trimmed = text.trim();
    if (!trimmed && !photoUrl && !videoUrl && !fileUrl && !audioUrl) return;

    const myTask = currentUser.role === 'ENGINEER'
      ? findWorkerActiveTask(currentUser.id, shiftTasks)
      : null;

    const msg: ChatMessage = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      room: room || 'local',
      senderId: currentUser.id,
      senderName: currentUser.name,
      senderRole: currentUser.role,
      stand: myTask?.stand ?? currentUser.stand ?? null,
      tail: myTask?.tail ?? currentUser.tail ?? null,
      taskLabel: myTask?.taskLabel ?? null,
      recipientId,
      text: trimmed,
      photoUrl: photoUrl || null,
      videoUrl: videoUrl || null,
      fileUrl: fileUrl || null,
      fileName: fileName || null,
      fileSize: fileSize || null,
      audioUrl: audioUrl || null,
      audioDuration: audioDuration || null,
      transcription: transcription || null,
      timestamp: Date.now(),
      read: true
    };

    // 1. Локально добавляем
    setMessages(prev => {
      const next = [...prev, msg];
      saveChatHistory(room, next);
      return next;
    });

    // 2. В BroadcastChannel (между вкладками)
    broadcastRef.current?.postMessage({ t: 'chat_msg', message: msg });

    // 3. На сервер LineOps WebSocket (если подключен)
    if (serverLink) {
      serverLink.send({ t: 'chat_msg', message: msg });
    }
  }, [currentUser, room, serverLink, shiftTasks]);

  // Архив чатов (до 100 завершённых диалогов и задач)
  const [archive, setArchive] = useState<ArchivedChatSummary[]>(() => loadChatArchive(room));

  // Автоматическое наполнение архива по завершённым вызовам и закрытым диалогам
  useEffect(() => {
    const list: ArchivedChatSummary[] = [...loadChatArchive(room)];
    const existingIds = new Set(list.map(a => a.id));

    // 1. Завершённые заявки с бригадой
    for (const t of shiftTasks) {
      if (t.status === 'COMPLETED') {
        const brigadeId = `crew_${t.id}`;
        if (!existingIds.has(brigadeId)) {
          const crewMsgs = messages.filter(m => m.recipientId === brigadeId);
          const lastMsg = crewMsgs[crewMsgs.length - 1];
          const members = (t.crew || []).map(c => c.workerName.split(' ')[0]).join(', ');
          list.unshift({
            id: brigadeId,
            title: `Бригада: ${t.id}`,
            subtitle: `Стоянка ${t.standLabel}${t.tailNumber ? ` [${t.tailNumber}]` : ''} · ${members}`,
            role: 'ENGINEER',
            stand: t.standLabel,
            tail: t.tailNumber,
            taskLabel: `${t.id} · ст. ${t.standLabel}`,
            lastMessageText: lastMsg?.text || (lastMsg?.audioUrl ? '🎤 Голосовое' : 'Заявка закрыта'),
            timestamp: lastMsg?.timestamp || Date.now(),
            messageCount: crewMsgs.length
          });
          existingIds.add(brigadeId);
        }
      }
    }

    const trimmed = list.slice(0, 100);
    setArchive(trimmed);
    saveChatArchive(room, trimmed);
  }, [messages, room, shiftTasks]);

  // Непрочитанные сообщения для текущего пользователя
  const unreadPerContact = useMemo(() => {
    const counts: Record<string, number> = {};
    const myId = currentUser.id;
    const isDesk = currentUser.role === 'DISPATCHER' || currentUser.role === 'SHIFT_LEAD';
    const myTask = currentUser.role === 'ENGINEER' ? findWorkerActiveTask(myId, shiftTasks) : null;
    const myBrigadeId = myTask && myTask.crew.length > 1 ? `crew_${myTask.taskId}` : null;

    for (const m of messages) {
      // Свои сообщения не считаем
      if (m.senderId === myId) continue;

      let threadId = m.recipientId;
      if (m.recipientId === 'all') {
        threadId = 'all';
      } else if (m.recipientId === 'desk') {
        threadId = 'desk';
      } else if (m.recipientId === 'lead') {
        threadId = 'lead';
      } else if (m.recipientId.startsWith('crew_')) {
        threadId = m.recipientId;
      } else if (isDesk) {
        threadId = m.senderId;
      } else {
        threadId = m.senderId;
      }

      if (threadId === activeContactId) continue;

      // Проверяем, адресовано ли сообщение мне
      const isForMe = m.recipientId === 'all'
        || m.recipientId === myId
        || (isDesk && (m.recipientId === 'desk' || m.recipientId === 'lead'))
        || (myBrigadeId && m.recipientId === myBrigadeId);

      if (isForMe) {
        counts[threadId] = (counts[threadId] || 0) + 1;
      }
    }
    return counts;
  }, [activeContactId, currentUser.id, currentUser.role, messages, shiftTasks]);

  const totalUnreadCount = useMemo(() => {
    return Object.values(unreadPerContact).reduce((sum, n) => sum + n, 0);
  }, [unreadPerContact]);

  // Список контактов смены
  const contacts = useMemo<ChatContact[]>(() => {
    const list: ChatContact[] = [];
    const isDesk = currentUser.role === 'DISPATCHER' || currentUser.role === 'SHIFT_LEAD';

    // 1. Общий канал
    const lastAllMsg = [...messages].reverse().find(m => m.recipientId === 'all');
    list.push({
      id: 'all',
      name: 'Общий эфир смены',
      role: 'DISPATCHER',
      isOnline: true,
      unreadCount: unreadPerContact['all'] || 0,
      lastMessage: lastAllMsg ?? null
    });

    // 2. Если мы инженер:
    if (!isDesk) {
      // Начальник смены
      const lastLeadMsg = [...messages].reverse().find(m =>
        (m.recipientId === 'lead' && (m.senderId === currentUser.id || m.senderRole === 'SHIFT_LEAD')) ||
        (m.senderId === 'lead' && m.recipientId === currentUser.id)
      );
      list.push({
        id: 'lead',
        name: 'Начальник смены',
        role: 'SHIFT_LEAD',
        isOnline: onlineDesks.some(d => d.role === 'SHIFT_LEAD') || onlineDesks.length > 0,
        unreadCount: unreadPerContact['lead'] || 0,
        lastMessage: lastLeadMsg ?? null
      });

      // Диспетчерская
      const lastDeskMsg = [...messages].reverse().find(m =>
        (m.senderId === 'desk' && m.recipientId === currentUser.id) ||
        (m.senderId === currentUser.id && m.recipientId === 'desk')
      );
      list.push({
        id: 'desk',
        name: 'Диспетчерская ОТО',
        role: 'DISPATCHER',
        isOnline: onlineDesks.length > 0,
        unreadCount: unreadPerContact['desk'] || 0,
        lastMessage: lastDeskMsg ?? null
      });

      // Динамическая группа «Бригада»: составляется, если на активную заявку назначено > 1 человека (соло — без группы)
      const myTask = findWorkerActiveTask(currentUser.id, shiftTasks);
      if (myTask && myTask.crew.length > 1) {
        const brigadeId = `crew_${myTask.taskId}`;
        const lastCrewMsg = [...messages].reverse().find(m => m.recipientId === brigadeId);
        const members = myTask.crew.filter(c => c.workerId !== currentUser.id).map(c => c.workerName.split(' ')[0]).join(', ');
        list.push({
          id: brigadeId,
          name: `Бригада: ${myTask.taskId}`,
          role: 'ENGINEER',
          stand: myTask.stand,
          tail: myTask.tail,
          currentTaskLabel: myTask.taskLabel,
          currentTaskId: myTask.taskId,
          isBrigade: true,
          specialization: `Состав: вы + ${members}`,
          isOnline: true,
          unreadCount: unreadPerContact[brigadeId] || 0,
          lastMessage: lastCrewMsg ?? null
        });
      }
    }

    // 3. Сотрудники смены (коллеги-инженеры / техники)
    for (const w of shiftWorkers) {
      if (w.id === currentUser.id) continue;
      const taskInfo = findWorkerActiveTask(w.id, shiftTasks);
      const isOnline = onlineEngineers.includes(w.id);

      const lastWorkerMsg = [...messages].reverse().find(m =>
        (m.senderId === w.id && (m.recipientId === currentUser.id || (isDesk && m.recipientId === 'desk'))) ||
        (m.senderId === currentUser.id && m.recipientId === w.id)
      );

      list.push({
        id: w.id,
        name: w.name,
        role: 'ENGINEER',
        stand: taskInfo?.stand ?? null,
        tail: taskInfo?.tail ?? null,
        currentTaskLabel: taskInfo?.taskLabel ?? null,
        currentTaskId: taskInfo?.taskId ?? null,
        specialization: w.position || w.categoryCode,
        isOnline,
        unreadCount: unreadPerContact[w.id] || 0,
        lastMessage: lastWorkerMsg ?? null
      });
    }

    // 4. Пилоты (если есть входящие сообщения от экипажей)
    const pilotIds = new Set<string>();
    for (const m of messages) {
      if (m.senderRole === 'PILOT' && !pilotIds.has(m.senderId)) {
        pilotIds.add(m.senderId);
        const lastPilotMsg = [...messages].reverse().find(msg => msg.senderId === m.senderId || msg.recipientId === m.senderId);
        list.push({
          id: m.senderId,
          name: m.senderName || 'Пилот',
          role: 'PILOT',
          stand: m.stand ?? null,
          tail: m.tail ?? null,
          isOnline: true,
          unreadCount: unreadPerContact[m.senderId] || 0,
          lastMessage: lastPilotMsg ?? null
        });
      }
    }

    // Сортировка: непрочитанные выше, затем по времени последнего сообщения, затем онлайн
    return list.sort((a, b) => {
      if (a.id === 'all') return -1;
      if (b.id === 'all') return 1;
      if (a.id === 'lead') return -1;
      if (b.id === 'lead') return 1;
      if (a.id === 'desk') return -1;
      if (b.id === 'desk') return 1;
      if (a.isBrigade && !b.isBrigade) return -1;
      if (!a.isBrigade && b.isBrigade) return 1;
      if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
      const timeA = a.lastMessage?.timestamp || 0;
      const timeB = b.lastMessage?.timestamp || 0;
      if (timeA !== timeB) return timeB - timeA;
      if (a.isOnline !== b.isOnline) return Number(b.isOnline) - Number(a.isOnline);
      return a.name.localeCompare(b.name);
    });
  }, [currentUser, messages, onlineDesks, onlineEngineers, shiftTasks, shiftWorkers, unreadPerContact]);

  // Сообщения выбранного контакта
  const activeMessages = useMemo(() => {
    if (!activeContactId) return [];
    const myId = currentUser.id;
    const isDesk = currentUser.role === 'DISPATCHER' || currentUser.role === 'SHIFT_LEAD';

    if (activeContactId === 'all') {
      return messages.filter(m => m.recipientId === 'all');
    }

    if (activeContactId === 'desk') {
      return messages.filter(m =>
        (m.senderId === 'desk' && m.recipientId === myId) ||
        (m.senderId === myId && m.recipientId === 'desk')
      );
    }

    if (activeContactId === 'lead') {
      return messages.filter(m =>
        (m.recipientId === 'lead' && (m.senderId === myId || m.senderRole === 'SHIFT_LEAD')) ||
        (m.senderId === 'lead' && m.recipientId === myId) ||
        (m.senderRole === 'SHIFT_LEAD' && (m.recipientId === myId || m.recipientId === 'all'))
      );
    }

    if (activeContactId.startsWith('crew_')) {
      return messages.filter(m => m.recipientId === activeContactId);
    }

    // Личный диалог с сотрудником или пилотом
    return messages.filter(m => {
      const match1 = (m.senderId === activeContactId && (m.recipientId === myId || (isDesk && m.recipientId === 'desk')));
      const match2 = ((m.senderId === myId || (isDesk && m.senderId === 'desk')) && m.recipientId === activeContactId);
      return match1 || match2;
    });
  }, [activeContactId, currentUser.id, currentUser.role, messages]);

  const activeContact = useMemo(() => {
    return contacts.find(c => c.id === activeContactId) || null;
  }, [activeContactId, contacts]);

  return {
    messages,
    contacts,
    archive,
    activeContactId,
    setActiveContactId,
    activeContact,
    activeMessages,
    sendMessage,
    unreadCount: totalUnreadCount,
    unreadPerContact,
    handleIncomingServerMessage,
    requestHistory
  };
}
