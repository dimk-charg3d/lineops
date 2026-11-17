import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatAttachmentPayload, ChatContact, ChatMessage, ChatRole } from '../types/chat';
import { OtoTask, Worker } from '../types';
import {
  findWorkerStand,
  formatContactLabel,
  loadChatHistory,
  openChatBroadcast,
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

  // Обработка сообщений с сервера WebSocket (если подключен)
  useEffect(() => {
    if (!serverLink) return;
    // Запрос истории при подключении
    serverLink.send({ t: 'chat_history' });
  }, [serverLink, room]);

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

    const myStand = currentUser.role === 'ENGINEER'
      ? findWorkerStand(currentUser.id, shiftTasks)
      : null;

    const msg: ChatMessage = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      room: room || 'local',
      senderId: currentUser.id,
      senderName: currentUser.name,
      senderRole: currentUser.role,
      stand: myStand?.stand ?? currentUser.stand ?? null,
      tail: myStand?.tail ?? currentUser.tail ?? null,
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

  // Непрочитанные сообщения для текущего пользователя
  const unreadPerContact = useMemo(() => {
    const counts: Record<string, number> = {};
    const myId = currentUser.id;
    const isDesk = currentUser.role === 'DISPATCHER' || currentUser.role === 'SHIFT_LEAD';

    for (const m of messages) {
      // Свои сообщения не считаем
      if (m.senderId === myId) continue;
      // Если тред сейчас активен и открыт, сообщение считается прочитанным
      const threadId = m.recipientId === 'all'
        ? 'all'
        : (isDesk ? m.senderId : (m.recipientId === 'desk' ? 'desk' : m.senderId));

      if (threadId === activeContactId) continue;

      // Проверяем, адресовано ли сообщение мне
      const isForMe = m.recipientId === 'all'
        || m.recipientId === myId
        || (isDesk && m.recipientId === 'desk');

      if (isForMe) {
        counts[threadId] = (counts[threadId] || 0) + 1;
      }
    }
    return counts;
  }, [activeContactId, currentUser.id, currentUser.role, messages]);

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

    // 2. Если мы инженер — контакт диспетчерской
    if (!isDesk) {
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
    }

    // 3. Сотрудники смены (инженеры / техники)
    for (const w of shiftWorkers) {
      if (w.id === currentUser.id) continue;
      const standInfo = findWorkerStand(w.id, shiftTasks);
      const isOnline = onlineEngineers.includes(w.id);

      const lastWorkerMsg = [...messages].reverse().find(m =>
        (m.senderId === w.id && (m.recipientId === currentUser.id || (isDesk && m.recipientId === 'desk'))) ||
        (m.senderId === currentUser.id && m.recipientId === w.id)
      );

      list.push({
        id: w.id,
        name: w.name,
        role: 'ENGINEER',
        stand: standInfo?.stand ?? null,
        tail: standInfo?.tail ?? null,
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
      if (a.id === 'desk') return -1;
      if (b.id === 'desk') return 1;
      if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
      const timeA = a.lastMessage?.timestamp || 0;
      const timeB = b.lastMessage?.timestamp || 0;
      if (timeA !== timeB) return timeB - timeA;
      if (a.isOnline !== b.isOnline) return Number(b.isOnline) - Number(a.isOnline);
      return a.name.localeCompare(b.name);
    });
  }, [currentUser, messages, onlineDesks.length, onlineEngineers, shiftTasks, shiftWorkers, unreadPerContact]);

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
    activeContactId,
    setActiveContactId,
    activeContact,
    activeMessages,
    sendMessage,
    unreadCount: totalUnreadCount,
    unreadPerContact,
    handleIncomingServerMessage
  };
}
