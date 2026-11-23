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
  getStandChatId,
  isChatActive,
  loadChatArchive,
  loadChatFromIndexedDB,
  loadChatHistory,
  loadDeletedForMe,
  ONE_WEEK_MS,
  openChatBroadcast,
  parseStandChatId,
  saveChatArchive,
  saveChatHistory,
  saveChatToIndexedDB,
  saveDeletedForMe
} from '../services/lineTime';
import { ServerLink } from '../services/serverLink';
import { playNotificationChime } from '../services/alarmSound';
import { notifyDesktop } from '../services/desktop';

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
  simClockSec?: number;
}

export function useLineTime(opts: UseLineTimeOptions) {
  const {
    room,
    currentUser,
    shiftWorkers = [],
    shiftTasks = [],
    onlineEngineers = [],
    onlineDesks = [],
    serverLink,
    simClockSec
  } = opts;

  const [messages, setMessages] = useState<ChatMessage[]>(() => loadChatHistory(room));
  const [activeContactId, setActiveContactId] = useState<string | null>('all');
  const broadcastRef = useRef<BroadcastChannel | null>(null);
  const shiftWorkersRef = useRef(shiftWorkers);
  shiftWorkersRef.current = shiftWorkers;

  // Сброс и загрузка истории при смене комнаты или пользователя
  useEffect(() => {
    const isMatchingRoom = (m: ChatMessage) => (m.room ? m.room === room : room === 'local');
    const initial = loadChatHistory(room).filter(isMatchingRoom);
    setMessages(initial);
    setActiveContactId('all');

    let active = true;
    void loadChatFromIndexedDB(room).then(idb => {
      if (!active || !idb || idb.length === 0) return;
      setMessages(prev => {
        const byId = new Map(idb.filter(isMatchingRoom).map(m => [m.id, m]));
        for (const p of prev) {
          if (isMatchingRoom(p) && !byId.has(p.id)) {
            byId.set(p.id, p);
          }
        }
        return Array.from(byId.values()).sort((a, b) => a.timestamp - b.timestamp);
      });
    });
    return () => { active = false; };
  }, [room, currentUser.id]);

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
          const sender = msg.senderName || 'Коллега';
          const text = msg.text || (msg.audioUrl ? '🎤 Голосовое сообщение' : 'Вложение');
          notifyDesktop(`LineTime · ${sender}`, text, { urgency: 'low' });
        }
        setMessages(prev => {
          if (prev.some(m => m.id === msg.id)) return prev;
          const next = [...prev, msg];
          saveChatHistory(room, next);
          return next;
        });
        // Пересылаем на сервер только локально созданные сообщения без внешнего сетевого источника
        if (serverLink && data.origin === 'local' && msg.senderId === currentUser.id) {
          serverLink.send({ t: 'chat_msg', message: msg });
        }
      } else if (data.t === 'chat_updated' && data.message) {
        const updated = data.message as ChatMessage;
        setMessages(prev => {
          const next = prev.map(m => m.id === updated.id ? { ...m, ...updated } : m);
          saveChatHistory(room, next);
          return next;
        });
      } else if (data.t === 'chat_read') {
        const contactId = data.contactId as string;
        const readerId = data.readerId as string;
        const ids = Array.isArray(data.ids) ? new Set(data.ids) : null;
        setMessages(prev => {
          let changed = false;
          const next = prev.map(m => {
            if (ids ? ids.has(m.id) : (m.recipientId === readerId || m.recipientId === contactId || m.senderId === contactId)) {
              if (!m.read) {
                changed = true;
                return { ...m, read: true };
              }
            }
            return m;
          });
          if (changed) {
            saveChatHistory(room, next);
            return next;
          }
          return prev;
        });
      }
    };

    return () => {
      bc.onmessage = null;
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
  }, [serverLink, room, currentUser.id, requestHistory]);

  // Приём сообщений извне (вызывается из ServerLink onMessage)
  const handleIncomingServerMessage = useCallback((raw: Record<string, unknown>) => {
    if (raw.t === 'chat_msg' && raw.message && typeof raw.message === 'object') {
      const msg = raw.message as ChatMessage;
      if (msg.room && room && msg.room !== room) return;
      if (msg.senderId !== currentUser.id) {
        playNotificationChime();
        const sender = msg.senderName || 'Коллега';
        const text = msg.text || (msg.audioUrl ? '🎤 Голосовое сообщение' : 'Вложение');
        notifyDesktop(`LineTime · ${sender}`, text, { urgency: 'low' });
      }
      setMessages(prev => {
        if (prev.some(m => m.id === msg.id)) return prev;
        const next = [...prev, msg];
        saveChatHistory(room, next);
        return next;
      });
      // Синхронизируем с соседними вкладками через BroadcastChannel
      try {
        broadcastRef.current?.postMessage({ t: 'chat_msg', message: msg });
      } catch { /* канал закрыт */ }
    } else if (raw.t === 'chat_updated' && raw.message && typeof raw.message === 'object') {
      const updated = raw.message as ChatMessage;
      if (updated.room && updated.room !== room) return;
      setMessages(prev => {
        const next = prev.map(m => m.id === updated.id ? { ...m, ...updated } : m);
        saveChatHistory(room, next);
        return next;
      });
    } else if (raw.t === 'chat_read') {
      const contactId = raw.contactId as string;
      const readerId = raw.readerId as string;
      const ids = Array.isArray(raw.ids) ? new Set(raw.ids) : null;
      setMessages(prev => {
        let changed = false;
        const next = prev.map(m => {
          if (ids ? ids.has(m.id) : (m.recipientId === readerId || m.recipientId === contactId || m.senderId === contactId)) {
            if (!m.read) {
              changed = true;
              return { ...m, read: true };
            }
          }
          return m;
        });
        if (changed) {
          saveChatHistory(room, next);
          return next;
        }
        return prev;
      });
    } else if (raw.t === 'chat_history' && Array.isArray(raw.messages)) {
      const incoming = (raw.messages as ChatMessage[]).filter(m => Boolean(m && m.id && (m.room && room ? m.room === room : true)));
      setMessages(prev => {
        const incomingIds = new Set(incoming.map(m => m.id));
        // Сохраняем локальные сообщения этой же комнаты, которых ещё нет в ответе сервера
        const pendingLocal = prev.filter(m => m && m.id && (m.room && room ? m.room === room : true) && !incomingIds.has(m.id));
        const combined = [...incoming, ...pendingLocal].sort((a, b) => a.timestamp - b.timestamp);
        saveChatHistory(room, combined);
        void saveChatToIndexedDB(room, combined);
        return combined;
      });
    }
  }, [currentUser.id, room]);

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
      stand: (recipientId?.startsWith('stand_') ? parseStandChatId(recipientId)?.stand : null) ?? myTask?.stand ?? currentUser.stand ?? null,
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
      simTime: typeof simClockSec === 'number' && Number.isFinite(simClockSec) ? Math.round(simClockSec) : null,
      read: false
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

  useEffect(() => {
    setArchive(loadChatArchive(room));
  }, [room]);

  // Автоматическое наполнение единого архива: завершённые вызовы и диалоги старше 7 дней
  useEffect(() => {
    const list: ArchivedChatSummary[] = [...loadChatArchive(room)];
    const existingIds = new Set(list.map(a => a.id));
    const now = Date.now();

    // 1. Stand-чаты (человек - стоянка): если задача завершена или последнее сообщение старше 7 дней
    const standMap = new Map<string, { stand: string; workerId: string; msgs: ChatMessage[] }>();
    for (const m of messages) {
      if (m.recipientId?.startsWith('stand_')) {
        const parsed = parseStandChatId(m.recipientId);
        if (parsed) {
          if (!standMap.has(m.recipientId)) {
            standMap.set(m.recipientId, { stand: parsed.stand, workerId: parsed.workerId, msgs: [] });
          }
          standMap.get(m.recipientId)!.msgs.push(m);
        }
      }
    }

    standMap.forEach(({ stand, workerId, msgs }, key) => {
      const lastMsg = msgs[msgs.length - 1];
      const isCurrentlyAssigned = shiftTasks.some(t =>
        t.status !== 'COMPLETED' &&
        t.standLabel === stand &&
        t.crew?.some(c => c.workerId === workerId)
      );
      // Если сотрудник сейчас не на этой стоянке — чат фиксируется в едином архиве
      if (!isCurrentlyAssigned) {
        const worker = shiftWorkersRef.current.find(w => w.id === workerId);
        const workerName = worker?.name || lastMsg?.senderName || 'Инженер ОТО';
        const taskInfo = shiftTasks.find(t => t.standLabel === stand && t.crew?.some(c => c.workerId === workerId));
        const item: ArchivedChatSummary = {
          id: key,
          title: `Стоянка ${stand} · ${workerName}`,
          subtitle: `Борт ${taskInfo?.tailNumber || lastMsg?.tail || '—'} · Завершена`,
          role: 'ENGINEER',
          stand,
          tail: taskInfo?.tailNumber || lastMsg?.tail || null,
          taskLabel: taskInfo ? `${taskInfo.id} (ст. ${stand})` : `ст. ${stand}`,
          lastMessageText: lastMsg?.text || (lastMsg?.audioUrl ? '🎤 Голосовое' : lastMsg?.photoUrl ? '📷 Фото' : 'Завершена'),
          timestamp: lastMsg?.timestamp || now,
          messageCount: msgs.length
        };
        const existingIdx = list.findIndex(a => a.id === key);
        if (existingIdx >= 0) {
          list[existingIdx] = item;
        } else {
          list.unshift(item);
          existingIds.add(key);
        }
      }
    });

    // 2. Завершённые заявки с бригадой
    for (const t of shiftTasks) {
      if (t.status === 'COMPLETED') {
        const brigadeId = `crew_${t.id}`;
        if (!existingIds.has(brigadeId)) {
          const crewMsgs = messages.filter(m => m.recipientId === brigadeId);
          const lastMsg = crewMsgs[crewMsgs.length - 1];
          const members = (t.crew || []).map(c => (c.workerName ? c.workerName.split(' ')[0] : (c.workerId || 'Инженер'))).join(', ');
          list.unshift({
            id: brigadeId,
            title: `Бригада: ${t.id}`,
            subtitle: `Стоянка ${t.standLabel}${t.tailNumber ? ` [${t.tailNumber}]` : ''} · ${members}`,
            role: 'ENGINEER',
            stand: t.standLabel,
            tail: t.tailNumber,
            taskLabel: `${t.id} · ст. ${t.standLabel}`,
            lastMessageText: lastMsg?.text || (lastMsg?.audioUrl ? '🎤 Голосовое' : 'Заявка закрыта'),
            timestamp: lastMsg?.timestamp || now,
            messageCount: crewMsgs.length
          });
          existingIds.add(brigadeId);
        }
      }
    }

    const trimmed = list.sort((a, b) => b.timestamp - a.timestamp).slice(0, 100);
    setArchive(prev => {
      if (
        prev.length === trimmed.length &&
        prev.every((item, i) => item.id === trimmed[i]?.id && item.timestamp === trimmed[i]?.timestamp && item.messageCount === trimmed[i]?.messageCount)
      ) {
        return prev;
      }
      saveChatArchive(room, trimmed);
      return trimmed;
    });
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
      // Уже прочитанные сообщения не считаем
      if (m.read) continue;

      let threadId = m.recipientId;
      if (m.recipientId === 'all') {
        threadId = 'all';
      } else if (m.recipientId?.startsWith('stand_')) {
        threadId = m.recipientId;
      } else if (m.recipientId?.startsWith('crew_')) {
        threadId = m.recipientId;
      } else if (isDesk) {
        threadId = m.recipientId === 'desk' || m.recipientId === 'lead' || m.recipientId?.startsWith('op_') ? m.senderId : m.recipientId;
      } else {
        // Для инженера: если сообщение от диспетчера, тред — 'desk'
        if (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD' || m.senderId === 'desk' || m.senderId?.startsWith('op_')) {
          threadId = 'desk';
        } else {
          threadId = m.senderId;
        }
      }

      if (threadId === activeContactId) continue;

      // Проверяем, адресовано ли сообщение мне
      const isForMe = m.recipientId === 'all'
        || m.recipientId === myId
        || (m.recipientId?.startsWith('stand_') && (isDesk || m.recipientId.includes(myId)))
        || (isDesk && (m.recipientId === 'desk' || m.recipientId === 'lead' || m.recipientId?.startsWith('op_')))
        || (!isDesk && (m.recipientId === 'desk' || m.recipientId === myId))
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

  // Список контактов смены:
  // «Общий эфир смены» и «Диспетчерская ОТО» (для инженеров).
  // Каждое сочетание «человек - стоянка» уникально, активно 7 дней, затем уходит в архив.
  const contacts = useMemo<ChatContact[]>(() => {
    const list: ChatContact[] = [];
    const isDesk = currentUser.role === 'DISPATCHER' || currentUser.role === 'SHIFT_LEAD';
    const now = Date.now();

    // 1. Общий эфир смены (всегда есть)
    const lastAllMsg = [...messages].reverse().find(m => m.recipientId === 'all');
    list.push({
      id: 'all',
      name: 'Общий эфир смены',
      role: 'DISPATCHER',
      isOnline: true,
      unreadCount: unreadPerContact['all'] || 0,
      lastMessage: lastAllMsg ?? null
    });

    // Для инженера: прямой канал с диспетчерской ОТО
    if (!isDesk) {
      const lastDeskMsg = [...messages].reverse().find(m =>
        (m.recipientId === 'desk' && m.senderId === currentUser.id) ||
        (m.recipientId === currentUser.id && (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD' || m.senderId === 'desk' || m.senderId?.startsWith('op_'))) ||
        (m.senderId === 'desk' && (m.recipientId === currentUser.id || m.recipientId === 'all'))
      );
      list.push({
        id: 'desk',
        name: 'Диспетчерская ОТО',
        role: 'DISPATCHER',
        isOnline: onlineDesks.length > 0 || true,
        unreadCount: unreadPerContact['desk'] || 0,
        lastMessage: lastDeskMsg ?? null
      });
    }

    // 2. Чаты «человек - стоянка» (stand_${stand}_${workerId})
    const standChatsMap = new Map<string, {
      stand: string;
      workerId: string;
      workerName: string;
      tail?: string | null;
      taskId?: string | null;
      taskLabel?: string | null;
      isCurrentlyAssigned: boolean;
      lastMsg?: ChatMessage | null;
    }>();

    // Активные задачи смены
    for (const t of shiftTasks) {
      if (t.standLabel && Array.isArray(t.crew)) {
        const isAssigned = t.status !== 'COMPLETED';
        for (const c of t.crew) {
          const key = getStandChatId(t.standLabel, c.workerId);
          standChatsMap.set(key, {
            stand: t.standLabel,
            workerId: c.workerId,
            workerName: c.workerName,
            tail: t.tailNumber,
            taskId: t.id,
            taskLabel: `${t.id} (ст. ${t.standLabel})`,
            isCurrentlyAssigned: isAssigned
          });
        }
      }
    }

    // Сообщения истории с префиксом stand_ (сохраняют активность до 7 дней)
    for (const m of messages) {
      if (m.recipientId?.startsWith('stand_')) {
        const parsed = parseStandChatId(m.recipientId);
        if (parsed) {
          const existing = standChatsMap.get(m.recipientId);
          if (existing) {
            if (!existing.lastMsg || m.timestamp > existing.lastMsg.timestamp) {
              existing.lastMsg = m;
            }
          } else {
            const worker = shiftWorkers.find(w => w.id === parsed.workerId);
            standChatsMap.set(m.recipientId, {
              stand: parsed.stand,
              workerId: parsed.workerId,
              workerName: worker?.name || (m.senderId === parsed.workerId ? m.senderName : 'Инженер ОТО'),
              tail: m.tail,
              isCurrentlyAssigned: false,
              lastMsg: m
            });
          }
        }
      }
    }

    // Добавляем активные stand-чаты
    standChatsMap.forEach((info, key) => {
      const lastTime = info.lastMsg?.timestamp || 0;
      const active = isChatActive(lastTime, info.isCurrentlyAssigned, now);
      if (!active) return; // Старше 7 дней и не назначен — ушёл в единый архив

      // Инженер видит только свои стоянки
      if (!isDesk && info.workerId !== currentUser.id) return;

      const isOnline = isDesk ? onlineEngineers.includes(info.workerId) : onlineDesks.length > 0;
      const displayName = isDesk
        ? `Стоянка ${info.stand} · ${info.workerName}`
        : `Бригада · Ст. ${info.stand}`;

      list.push({
        id: key,
        name: displayName,
        role: 'ENGINEER',
        stand: info.stand,
        tail: info.tail,
        currentTaskLabel: info.taskLabel,
        currentTaskId: info.taskId,
        isBrigade: true,
        isOnline,
        unreadCount: unreadPerContact[key] || 0,
        lastMessage: info.lastMsg ?? null
      });
    });

    // 3. Динамическая группа «Бригада» (если на активную заявку назначено > 1 человека)
    if (!isDesk) {
      const myTask = findWorkerActiveTask(currentUser.id, shiftTasks);
      if (myTask && myTask.crew.length > 1) {
        const brigadeId = `crew_${myTask.taskId}`;
        const lastCrewMsg = [...messages].reverse().find(m => m.recipientId === brigadeId);
        const members = myTask.crew.filter(c => c.workerId !== currentUser.id).map(c => (c.workerName ? c.workerName.split(' ')[0] : (c.workerId || 'Инженер'))).join(', ');
        list.push({
          id: brigadeId,
          name: `Бригада: ${myTask.stand ? `Ст. ${myTask.stand}` : myTask.taskId}`,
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

    // 4. Коллеги (только для диспетчерской, у рабочего исключены):
    // Показываются в активных контактах, если есть сообщения < 7 дней или контакт выбран прямо сейчас
    if (isDesk) {
      for (const w of shiftWorkers) {
        if (w.id === currentUser.id) continue;
        const isOnline = onlineEngineers.includes(w.id);

        const workerMsgs = messages.filter(m =>
          (m.senderId === w.id && (m.recipientId === currentUser.id || (isDesk && m.recipientId === 'desk'))) ||
          (m.senderId === currentUser.id && m.recipientId === w.id)
        );
        const lastWorkerMsg = workerMsgs[workerMsgs.length - 1];
        const hasRecentMsg = lastWorkerMsg && (now - lastWorkerMsg.timestamp < ONE_WEEK_MS);
        const isCurrentlySelected = activeContactId === w.id;

        if (hasRecentMsg || isCurrentlySelected) {
          const taskInfo = findWorkerActiveTask(w.id, shiftTasks);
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
      }
    }

    // 5. Пилоты (если были сообщения от экипажей < 7 дней)
    const pilotIds = new Set<string>();
    for (const m of messages) {
      if (m.senderRole === 'PILOT' && !pilotIds.has(m.senderId)) {
        if (now - m.timestamp < ONE_WEEK_MS) {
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
    }

    // Сортировка: Общий эфир первым, затем непрочитанные, затем по времени последнего сообщения
    return list.sort((a, b) => {
      if (a.id === 'all') return -1;
      if (b.id === 'all') return 1;
      if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
      const timeA = a.lastMessage?.timestamp || 0;
      const timeB = b.lastMessage?.timestamp || 0;
      if (timeA !== timeB) return timeB - timeA;
      if (a.isOnline !== b.isOnline) return Number(b.isOnline) - Number(a.isOnline);
      return a.name.localeCompare(b.name);
    });
  }, [activeContactId, currentUser, messages, onlineDesks.length, onlineEngineers, shiftTasks, shiftWorkers, unreadPerContact]);

  // Сообщения выбранного контакта
  const activeMessages = useMemo(() => {
    if (!activeContactId) return [];
    const myId = currentUser.id;
    const isDesk = currentUser.role === 'DISPATCHER' || currentUser.role === 'SHIFT_LEAD';

    if (activeContactId === 'all') {
      return messages.filter(m => m.recipientId === 'all');
    }

    if (activeContactId?.startsWith('stand_')) {
      return messages.filter(m => m.recipientId === activeContactId);
    }

    if (activeContactId?.startsWith('crew_')) {
      return messages.filter(m => m.recipientId === activeContactId);
    }

    if (activeContactId === 'desk') {
      return messages.filter(m => {
        const isFromDeskToMe = (m.recipientId === myId) && (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD' || m.senderId === 'desk' || m.senderId?.startsWith('op_'));
        const isFromMeToDesk = (m.senderId === myId) && (m.recipientId === 'desk');
        const isDirectDesk = (m.senderId === 'desk' && m.recipientId === myId) || (m.senderId === myId && m.recipientId === 'desk');
        return isFromDeskToMe || isFromMeToDesk || isDirectDesk;
      });
    }

    if (activeContactId === 'lead') {
      return messages.filter(m =>
        (m.recipientId === 'lead' && (m.senderId === myId || m.senderRole === 'SHIFT_LEAD')) ||
        (m.senderId === 'lead' && m.recipientId === myId) ||
        (m.senderRole === 'SHIFT_LEAD' && (m.recipientId === myId || m.recipientId === 'all'))
      );
    }

    // Личный диалог с сотрудником или пилотом
    return messages.filter(m => {
      const isSenderDesk = m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD' || m.senderId === 'desk' || m.senderId?.startsWith('op_') || m.senderId === myId;
      const isRecipientDesk = m.recipientId === 'desk' || m.recipientId === 'lead' || m.recipientId === myId;

      const match1 = (m.senderId === activeContactId && (m.recipientId === myId || (isDesk && isRecipientDesk)));
      const match2 = ((m.senderId === myId || (isDesk && isSenderDesk)) && m.recipientId === activeContactId);
      return match1 || match2;
    });
  }, [activeContactId, currentUser.id, currentUser.role, messages]);

  const activeContact = useMemo<ChatContact | null>(() => {
    if (!activeContactId) return null;
    const found = contacts.find(c => c.id === activeContactId);
    if (found) return found;

    if (activeContactId === 'desk') {
      const lastDeskMsg = [...messages].reverse().find(m =>
        (m.recipientId === 'desk' && m.senderId === currentUser.id) ||
        (m.recipientId === currentUser.id && (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD' || m.senderId === 'desk' || m.senderId?.startsWith('op_'))) ||
        (m.senderId === 'desk' && (m.recipientId === currentUser.id || m.recipientId === 'all'))
      );
      return {
        id: 'desk',
        name: 'Диспетчерская ОТО',
        role: 'DISPATCHER',
        isOnline: true,
        unreadCount: unreadPerContact['desk'] || 0,
        lastMessage: lastDeskMsg ?? null
      };
    }

    // Проверяем в архиве
    const inArchive = archive.find(a => a.id === activeContactId);
    if (inArchive) {
      return {
        id: inArchive.id,
        name: inArchive.title,
        role: inArchive.role,
        stand: inArchive.stand,
        tail: inArchive.tail,
        currentTaskLabel: inArchive.taskLabel,
        isOnline: false,
        unreadCount: 0
      };
    }

    // Stand-чат (если ещё нет сообщений)
    if (activeContactId.startsWith('stand_')) {
      const parsed = parseStandChatId(activeContactId);
      if (parsed) {
        const worker = shiftWorkers.find(w => w.id === parsed.workerId);
        const isDesk = currentUser.role === 'DISPATCHER' || currentUser.role === 'SHIFT_LEAD';
        return {
          id: activeContactId,
          name: isDesk
            ? `Стоянка ${parsed.stand} · ${worker?.name || 'Инженер ОТО'}`
            : `Стоянка ${parsed.stand} (Диспетчерская)`,
          role: 'ENGINEER',
          stand: parsed.stand,
          isOnline: isDesk ? onlineEngineers.includes(parsed.workerId) : onlineDesks.length > 0,
          unreadCount: 0
        };
      }
    }

    // Коллега
    const worker = shiftWorkers.find(w => w.id === activeContactId);
    if (worker) {
      const taskInfo = findWorkerActiveTask(worker.id, shiftTasks);
      return {
        id: worker.id,
        name: worker.name,
        role: 'ENGINEER',
        stand: taskInfo?.stand ?? null,
        tail: taskInfo?.tail ?? null,
        currentTaskLabel: taskInfo?.taskLabel ?? null,
        currentTaskId: taskInfo?.taskId ?? null,
        specialization: worker.position || worker.categoryCode,
        isOnline: onlineEngineers.includes(worker.id),
        unreadCount: 0
      };
    }

    return null;
  }, [activeContactId, archive, contacts, currentUser.role, onlineDesks.length, onlineEngineers, shiftTasks, shiftWorkers]);

  // Локально скрытые сообщения («Удалить у себя»)
  const [deletedForMe, setDeletedForMe] = useState<Set<string>>(() => loadDeletedForMe(room));

  // Редактирование текста сообщения
  const editMessage = useCallback((id: string, newText: string) => {
    const trimmed = newText.trim();
    if (!trimmed) return;
    const now = Date.now();
    setMessages(prev => {
      const next = prev.map(m => m.id === id ? { ...m, text: trimmed, edited: true, editedAt: now } : m);
      saveChatHistory(room, next);
      return next;
    });
    serverLink?.send({ t: 'chat_update', id, text: trimmed });
    broadcastRef.current?.postMessage({ t: 'chat_updated', message: { id, text: trimmed, edited: true, editedAt: now } });
  }, [room, serverLink]);

  // Обновление расшифровки голосового сообщения
  const setTranscription = useCallback((id: string, transcription: string) => {
    const trimmed = transcription.trim();
    if (!trimmed) return;
    setMessages(prev => {
      const next = prev.map(m => m.id === id ? { ...m, transcription: trimmed } : m);
      saveChatHistory(room, next);
      return next;
    });
    serverLink?.send({ t: 'chat_update', id, transcription: trimmed });
    broadcastRef.current?.postMessage({ t: 'chat_updated', message: { id, transcription: trimmed } });
  }, [room, serverLink]);

  // Удаление сообщения: у себя (локально) или у всех
  const deleteMessage = useCallback((id: string, mode: 'for_me' | 'for_everyone') => {
    if (mode === 'for_me') {
      setDeletedForMe(prev => {
        const next = new Set(prev);
        next.add(id);
        saveDeletedForMe(room, next);
        return next;
      });
    } else {
      setMessages(prev => {
        const next = prev.map(m => m.id === id ? {
          ...m,
          deletedForEveryone: true,
          text: 'Сообщение удалено',
          photoUrl: null,
          videoUrl: null,
          fileUrl: null,
          fileName: null,
          fileSize: null,
          audioUrl: null,
          transcription: null
        } : m);
        saveChatHistory(room, next);
        return next;
      });
      serverLink?.send({ t: 'chat_update', id, deletedForEveryone: true });
      broadcastRef.current?.postMessage({
        t: 'chat_updated',
        message: { id, deletedForEveryone: true, text: 'Сообщение удалено' }
      });
    }
  }, [room, serverLink]);

  // Переключение реакции (👍, 👎, 👌) - строго одна реакция на человека
  const toggleReaction = useCallback((id: string, emoji: '👍' | '👎' | '👌') => {
    const myId = currentUser.id;
    setMessages(prev => {
      const next = prev.map(m => {
        if (m.id !== id) return m;
        const currentReactions: Record<string, string[]> = {};
        const alreadyHad = (m.reactions?.[emoji] || []).includes(myId);

        for (const [k, uids] of Object.entries(m.reactions || {})) {
          const cleaned = (uids || []).filter(u => u !== myId);
          if (cleaned.length > 0) currentReactions[k] = cleaned;
        }

        if (!alreadyHad) {
          currentReactions[emoji] = [...(currentReactions[emoji] || []), myId];
        }

        return { ...m, reactions: currentReactions };
      });
      saveChatHistory(room, next);
      return next;
    });
    serverLink?.send({ t: 'chat_update', id, reaction: emoji, senderId: currentUser.id });
  }, [currentUser.id, room, serverLink]);

  const filteredActiveMessages = useMemo(() => {
    return activeMessages.filter(m => !deletedForMe.has(m.id));
  }, [activeMessages, deletedForMe]);

  // Отметка сообщений контакта как прочитанных
  const markContactAsRead = useCallback((contactId: string | null) => {
    if (!contactId) return;
    const myId = currentUser.id;
    const isDesk = currentUser.role === 'DISPATCHER' || currentUser.role === 'SHIFT_LEAD';
    setMessages(prev => {
      let changed = false;
      const next = prev.map(m => {
        if (m.senderId === myId) return m;

        let threadId = m.recipientId;
        if (m.recipientId === 'all') {
          threadId = 'all';
        } else if (m.recipientId?.startsWith('stand_') || m.recipientId?.startsWith('crew_')) {
          threadId = m.recipientId;
        } else if (isDesk) {
          threadId = m.recipientId === 'desk' || m.recipientId === 'lead' || m.recipientId?.startsWith('op_') ? m.senderId : m.recipientId;
        } else {
          if (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD' || m.senderId === 'desk' || m.senderId?.startsWith('op_')) {
            threadId = 'desk';
          } else {
            threadId = m.senderId;
          }
        }

        const match = threadId === contactId
          || (contactId === 'all' && m.recipientId === 'all')
          || (contactId === 'desk' && (m.recipientId === 'desk' || m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD'))
          || (m.senderId === contactId)
          || (m.recipientId === contactId);

        if (match && !m.read) {
          changed = true;
          return { ...m, read: true };
        }
        return m;
      });
      if (changed) {
        saveChatHistory(room, next);
        serverLink?.send({ t: 'chat_read', contactId });
        broadcastRef.current?.postMessage({ t: 'chat_read', contactId, readerId: myId });
      }
      return changed ? next : prev;
    });
  }, [currentUser.id, currentUser.role, room, serverLink]);

  // Автоматическая отметка прочитанным при открытии диалога и при поступлении новых сообщений
  useEffect(() => {
    if (activeContactId) {
      markContactAsRead(activeContactId);
    }
  }, [activeContactId, markContactAsRead, messages.length]);

  return {
    messages,
    contacts,
    archive,
    activeContactId,
    setActiveContactId,
    activeContact,
    activeMessages: filteredActiveMessages,
    sendMessage,
    editMessage,
    deleteMessage,
    toggleReaction,
    setTranscription,
    markContactAsRead,
    unreadCount: totalUnreadCount,
    unreadPerContact,
    handleIncomingServerMessage,
    requestHistory
  };
}
