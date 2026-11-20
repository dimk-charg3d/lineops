import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Video,
  Paperclip,
  Mic,
  FileText,
  Download,
  Send,
  X,
  ArrowLeft,
  Users,
  Search,
  Check,
  CheckCheck,
  Maximize2,
  Minimize2,
  Trash2,
  Square,
  Archive,
  Edit3,
  Lock
} from 'lucide-react';
import { ArchivedChatSummary, ChatAttachmentPayload, ChatContact, ChatMessage, ChatRole } from '../types/chat';
import { formatContactLabel, formatFileSize, isImageFile, isVideoFile, readFileAsDataUrl } from '../services/lineTime';
import { compressImage } from '../services/imageCompression';
import { formatSimClock } from '../utils/time';
import { AudioMessagePlayer } from './AudioMessagePlayer';
import { VoiceMessageBubble } from './VoiceMessageBubble';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';

interface LineTimeWindowProps {
  onClose: () => void;
  contacts: ChatContact[];
  activeContactId: string | null;
  onSelectContact: (id: string | null) => void;
  activeContact: ChatContact | null;
  messages: ChatMessage[];
  onSendMessage: (recipientId: string, text: string, attachments?: ChatAttachmentPayload | string | null) => void;
  onEditMessage?: (id: string, text: string) => void;
  onDeleteMessage?: (id: string, mode: 'for_me' | 'for_everyone') => void;
  onToggleReaction?: (id: string, emoji: '👍' | '👎' | '👌') => void;
  onSetTranscription?: (id: string, transcription: string) => void;
  currentUserId: string;
  currentUser?: { id: string; name: string; role: ChatRole };
  archive?: ArchivedChatSummary[];
  isAuthed?: boolean;
  onRequireLogin?: () => void;
}

export const LineTimeWindow: React.FC<LineTimeWindowProps> = ({
  onClose,
  contacts,
  activeContactId,
  onSelectContact,
  activeContact,
  messages,
  onSendMessage,
  onEditMessage,
  onDeleteMessage,
  onToggleReaction,
  onSetTranscription,
  currentUserId,
  currentUser,
  archive = [],
  isAuthed,
  onRequireLogin
}) => {
  const [inputText, setInputText] = useState('');
  const [selectedPhoto, setSelectedPhoto] = useState<string | null>(null);
  const [selectedVideo, setSelectedVideo] = useState<{ url: string; name: string } | null>(null);
  const [selectedFile, setSelectedFile] = useState<{ url: string; name: string; size: number } | null>(null);
  const [photoCompressing, setPhotoCompressing] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarTab, setSidebarTab] = useState<'dialogs' | 'archive'>('dialogs');
  const [enlargedPhoto, setEnlargedPhoto] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  // Контекстное меню и режим редактирования
  const [contextMenu, setContextMenu] = useState<{ message: ChatMessage; x: number; y: number } | null>(null);
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [isFullScreen, setIsFullScreen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('lineops.linetime.fullscreen') !== 'false';
    } catch {
      return true;
    }
  });

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const voice = useVoiceRecorder();

  const toggleFullScreen = () => {
    setIsFullScreen(prev => {
      const next = !prev;
      try {
        localStorage.setItem('lineops.linetime.fullscreen', String(next));
      } catch {}
      return next;
    });
  };

  // Автоскролл к последнему сообщению
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeContactId]);

  // Закрытие контекстного меню, отмена редактирования, закрытие фото и закрытие окна по Escape
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (enlargedPhoto) {
          setEnlargedPhoto(null);
        } else if (contextMenu) {
          setContextMenu(null);
        } else if (editingMessage) {
          cancelEditing();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [enlargedPhoto, contextMenu, editingMessage, onClose]);

  // Обработка загрузки фото
  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileError(null);
    try {
      setPhotoCompressing(true);
      const compressed = await compressImage(file, 1280, 0.75);
      setSelectedPhoto(compressed);
    } catch (err) {
      console.error('Ошибка сжатия изображения', err);
      setFileError('Не удалось загрузить фото');
    } finally {
      setPhotoCompressing(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  // Обработка загрузки видео
  const handleVideoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileError(null);
    if (file.size > 15 * 1024 * 1024) {
      setFileError('Видео слишком большое (максимум 15 МБ)');
      if (videoInputRef.current) videoInputRef.current.value = '';
      return;
    }
    try {
      setFileLoading(true);
      const url = await readFileAsDataUrl(file);
      setSelectedVideo({ url, name: file.name });
    } catch (err) {
      console.error('Ошибка чтения видео', err);
      setFileError('Не удалось загрузить видео');
    } finally {
      setFileLoading(false);
      if (videoInputRef.current) videoInputRef.current.value = '';
    }
  };

  // Обработка загрузки документа/файла
  const handleDocSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileError(null);
    if (file.size > 15 * 1024 * 1024) {
      setFileError('Файл слишком большой (максимум 15 МБ)');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    try {
      setFileLoading(true);
      if (file.type.startsWith('image/') || isImageFile(undefined, file.name)) {
        const compressed = await compressImage(file, 1280, 0.75);
        setSelectedPhoto(compressed);
        setSelectedFile({ url: compressed, name: file.name, size: Math.round(compressed.length * 0.75) });
      } else if (file.type.startsWith('video/') || isVideoFile(undefined, file.name)) {
        const url = await readFileAsDataUrl(file);
        setSelectedVideo({ url, name: file.name });
        setSelectedFile(null);
      } else {
        const url = await readFileAsDataUrl(file);
        setSelectedFile({ url, name: file.name, size: file.size });
      }
    } catch (err) {
      console.error('Ошибка чтения файла', err);
      setFileError('Не удалось загрузить файл');
    } finally {
      setFileLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Меню действий (ПКМ / долгое нажатие)
  const handleContextMenu = (e: React.MouseEvent, msg: ChatMessage) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ message: msg, x: e.clientX, y: e.clientY });
  };

  const handleTouchStart = (e: React.TouchEvent, msg: ChatMessage) => {
    if (e.touches.length !== 1) return;
    const touch = e.touches[0];
    touchStartPosRef.current = { x: touch.clientX, y: touch.clientY };
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      setContextMenu({ message: msg, x: touch.clientX, y: touch.clientY });
    }, 450);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!touchStartPosRef.current || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = Math.abs(touch.clientX - touchStartPosRef.current.x);
    const dy = Math.abs(touch.clientY - touchStartPosRef.current.y);
    if (dx > 10 || dy > 10) {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleTouchEnd = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const startEditing = (msg: ChatMessage) => {
    setEditingMessage(msg);
    setInputText(msg.text || '');
    setContextMenu(null);
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  const cancelEditing = () => {
    setEditingMessage(null);
    setInputText('');
  };

  const handleSend = () => {
    if (!activeContactId) return;

    if (editingMessage) {
      const trimmed = inputText.trim();
      if (trimmed && onEditMessage) {
        onEditMessage(editingMessage.id, trimmed);
      }
      setEditingMessage(null);
      setInputText('');
      return;
    }

    const text = inputText.trim();
    const hasAttachments = selectedPhoto || selectedVideo || selectedFile || voice.recordedVoice;
    if (!text && !hasAttachments) return;

    const payload: ChatAttachmentPayload = {};
    if (selectedPhoto) payload.photoUrl = selectedPhoto;
    if (selectedVideo) payload.videoUrl = selectedVideo.url;
    if (selectedFile) {
      payload.fileUrl = selectedFile.url;
      payload.fileName = selectedFile.name;
      payload.fileSize = selectedFile.size;
      if (!payload.photoUrl && isImageFile(selectedFile.url, selectedFile.name)) {
        payload.photoUrl = selectedFile.url;
      }
    }
    if (voice.recordedVoice) {
      payload.audioUrl = voice.recordedVoice.audioUrl;
      payload.audioDuration = voice.recordedVoice.duration;
      payload.transcription = voice.transcription || voice.recordedVoice.transcription;
    }

    onSendMessage(activeContactId, text, payload);
    setInputText('');
    setSelectedPhoto(null);
    setSelectedVideo(null);
    setSelectedFile(null);
    voice.clearRecordedVoice();
    setFileError(null);
  };

  const handleFinishVoiceAndSend = async () => {
    if (!activeContactId) return;
    const voiceRes = await voice.stopRecording();
    if (!voiceRes) return;

    const text = inputText.trim();
    const payload: ChatAttachmentPayload = {
      audioUrl: voiceRes.audioUrl,
      audioDuration: voiceRes.duration,
      transcription: voiceRes.transcription || voice.transcription
    };
    if (selectedPhoto) payload.photoUrl = selectedPhoto;
    if (selectedVideo) payload.videoUrl = selectedVideo.url;
    if (selectedFile) {
      payload.fileUrl = selectedFile.url;
      payload.fileName = selectedFile.name;
      payload.fileSize = selectedFile.size;
    }

    onSendMessage(activeContactId, text, payload);
    setInputText('');
    setSelectedPhoto(null);
    setSelectedVideo(null);
    setSelectedFile(null);
    voice.clearRecordedVoice();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // Фильтрация контактов по поисковой строке
  const filteredContacts = contacts.filter(c => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const label = formatContactLabel(c).toLowerCase();
    const stand = c.stand?.toLowerCase() || '';
    const tail = c.tail?.toLowerCase() || '';
    return label.includes(q) || stand.includes(q) || tail.includes(q);
  });

  const filteredArchive = archive.filter(a => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const title = a.title.toLowerCase();
    const sub = a.subtitle?.toLowerCase() || '';
    const task = a.taskLabel?.toLowerCase() || '';
    const last = a.lastMessageText?.toLowerCase() || '';
    return title.includes(q) || sub.includes(q) || task.includes(q) || last.includes(q);
  });

  const onlineCount = contacts.filter(c => c.isOnline && c.id !== 'all').length;

  // Компонент списка контактов
  const ContactsList = (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--surface)]">
      {/* Вкладки: Диалоги и Архив */}
      <div className="flex items-center border-b p-1.5 gap-1 shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
        <button
          type="button"
          className={`flex-1 py-1.5 px-2 text-[12px] font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5 ${sidebarTab === 'dialogs' ? 'bg-white/15 font-semibold text-white' : 'opacity-70 hover:opacity-100'}`}
          onClick={() => setSidebarTab('dialogs')}
        >
          <span>Диалоги</span>
          <span className="num text-[10.5px] opacity-75">({contacts.length})</span>
        </button>
        <button
          type="button"
          className={`flex-1 py-1.5 px-2 text-[12px] font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5 ${sidebarTab === 'archive' ? 'bg-purple-500/20 font-semibold text-purple-200' : 'opacity-70 hover:opacity-100'}`}
          onClick={() => setSidebarTab('archive')}
        >
          <Archive className="w-3.5 h-3.5" />
          <span>Архив</span>
          <span className="num text-[10.5px] opacity-75">({archive.length})</span>
        </button>
      </div>

      {/* Поиск */}
      <div className="p-3 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 absolute left-2.5 text-neutral-400 pointer-events-none" />
          <input
            type="text"
            className="ui-input w-full pl-8 py-1.5 text-[12.5px]"
            placeholder={sidebarTab === 'archive' ? 'Поиск по архиву, вызову, стоянке…' : 'Поиск сотрудника, стоянки, борта…'}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="absolute right-2 text-neutral-400 hover:text-white"
              onClick={() => setSearchQuery('')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Список диалогов или Архива */}
      {sidebarTab === 'archive' ? (
        <div className="flex-1 min-h-0 overflow-y-auto divide-y" style={{ borderColor: 'var(--border)' }}>
          {filteredArchive.map(a => {
            const time = new Date(a.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
            const isSelected = activeContactId === a.id;
            return (
              <button
                key={a.id}
                type="button"
                className={`w-full p-3 text-left transition-colors flex items-start gap-3 ${isSelected ? 'bg-white/10' : 'hover:bg-white/5'}`}
                onClick={() => onSelectContact(a.id)}
              >
                <div className="relative shrink-0 mt-0.5">
                  <div
                    className="w-10 h-10 rounded-full flex items-center justify-center font-bold text-[12px] bg-purple-950/60 text-purple-300 border border-purple-800/40"
                  >
                    <Archive className="w-5 h-5" />
                  </div>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1 leading-tight">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold text-[13.5px] truncate">{a.title}</span>
                      {a.taskLabel && (
                        <span className="ui-tag num text-[9.5px] px-1 py-0.1 rounded font-mono font-semibold bg-sky-500/20 text-sky-300 shrink-0">
                          [{a.taskLabel}]
                        </span>
                      )}
                    </div>
                    {time && <span className="text-[10px] num opacity-60 shrink-0">{time}</span>}
                  </div>

                  {a.subtitle && (
                    <div className="text-[11.5px] opacity-70 truncate mt-0.5">{a.subtitle}</div>
                  )}

                  <div className="flex items-center justify-between gap-1 mt-1">
                    <p className="text-[12px] opacity-60 truncate leading-snug">
                      {a.lastMessageText || 'Нет сообщений'}
                    </p>
                    <span className="num text-[10px] opacity-60 shrink-0 font-mono">
                      {a.messageCount} сообщ.
                    </span>
                  </div>
                </div>
              </button>
            );
          })}

          {filteredArchive.length === 0 && (
            <div className="p-8 text-center text-[12.5px] opacity-60">
              {searchQuery ? 'Ничего не найдено в архиве' : 'Архив чатов пока пуст (до 100 завершённых вызовов)'}
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto divide-y" style={{ borderColor: 'var(--border)' }}>
          {filteredContacts.map(c => {
            const label = formatContactLabel(c);
            const lastText = c.lastMessage?.text ||
              (c.lastMessage?.photoUrl ? '📷 Фото дефекта' :
               c.lastMessage?.videoUrl ? '🎬 Видео' :
               c.lastMessage?.audioUrl ? (c.lastMessage.transcription ? `🎤 ${c.lastMessage.transcription}` : '🎤 Голосовое') :
               c.lastMessage?.fileUrl ? `📎 ${c.lastMessage.fileName || 'Файл'}` : 'Нет сообщений');
            const time = c.lastMessage
              ? (c.lastMessage.simTime != null
                ? formatSimClock(c.lastMessage.simTime).slice(0, 5)
                : new Date(c.lastMessage.timestamp).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false }))
              : '';
            const isSelected = activeContactId === c.id;

            return (
              <button
                key={c.id}
                type="button"
                className={`w-full p-3 text-left transition-colors flex items-start gap-3 ${isSelected ? 'bg-white/10' : 'hover:bg-white/5'}`}
                onClick={() => onSelectContact(c.id)}
              >
                <div className="relative shrink-0 mt-0.5">
                  <div
                    className="w-10 h-10 rounded-full flex items-center justify-center font-bold text-[12px]"
                    style={{ background: c.id === 'all' ? 'var(--accent)' : 'var(--surface-3)', color: 'var(--text)' }}
                  >
                    {c.id === 'all' ? <Users className="w-5 h-5" /> : label.slice(0, 2).toUpperCase()}
                  </div>
                  {c.isOnline && (
                    <span
                      className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2"
                      style={{ background: 'var(--ok)', borderColor: 'var(--surface)' }}
                    />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1 leading-tight">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold text-[13.5px] truncate">{label}</span>
                      {c.currentTaskLabel && (
                        <span className="ui-tag num text-[9.5px] px-1 py-0.1 rounded font-mono font-semibold bg-sky-500/20 text-sky-300 shrink-0">
                          [{c.currentTaskLabel}]
                        </span>
                      )}
                    </div>
                    {time && <span className="text-[10px] num opacity-60 shrink-0">{time}</span>}
                  </div>

                  <div className="flex items-center justify-between gap-1 mt-1">
                    <p className="text-[12px] opacity-70 truncate leading-snug">
                      {lastText}
                    </p>
                    {c.unreadCount > 0 && (
                      <span
                        className="num px-1.5 py-0.5 rounded-full text-[10px] font-bold text-white shrink-0"
                        style={{ background: 'var(--accent)' }}
                      >
                        {c.unreadCount}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}

          {filteredContacts.length === 0 && (
            <div className="p-8 text-center text-[12.5px] opacity-60">
              Контакты не найдены
            </div>
          )}
        </div>
      )}
    </div>
  );

  // Компонент переписки
  const ChatFeed = (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--surface)]">
      {/* Шапка активного диалога */}
      <div className="p-3 border-b relative flex items-center justify-center shrink-0 min-h-[50px]" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
        {!isFullScreen && activeContact && (
          <button
            type="button"
            className="ui-btn ui-btn-icon shrink-0 absolute left-3 top-1/2 -translate-y-1/2"
            onClick={() => onSelectContact(null)}
            title="К списку контактов"
            aria-label="Назад к контактам"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        )}
        <div className="text-[16px] font-bold flex items-center justify-center gap-2 leading-tight truncate max-w-full px-10">
          {activeContact ? (
            <>
              <span className="truncate">{formatContactLabel(activeContact)}</span>
              {activeContact.currentTaskLabel && (
                <span className="ui-tag num text-[10.5px] px-1.5 py-0.5 rounded font-mono font-semibold bg-sky-500/20 text-sky-300 shrink-0">
                  [{activeContact.currentTaskLabel}]
                </span>
              )}
              {activeContact.isOnline && (
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: 'var(--ok)' }} title="В сети" />
              )}
            </>
          ) : (
            'Выберите диалог'
          )}
        </div>
      </div>

      {/* Сообщения */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {messages.map(m => {
          const isMine = m.senderId === currentUserId
            || (Boolean(currentUser?.id) && m.senderId === currentUser?.id)
            || (Boolean(currentUser?.name) && Boolean(m.senderName) && m.senderName.trim().toLowerCase() === currentUser?.name.trim().toLowerCase())
            || (currentUserId === 'desk' && (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD'))
            || (Boolean(currentUser?.role) && (currentUser?.role === 'DISPATCHER' || currentUser?.role === 'SHIFT_LEAD') && (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD'));
          const senderLabel = formatContactLabel({
            name: m.senderName,
            role: m.senderRole,
            stand: m.stand,
            tail: m.tail
          });
          const time = m.simTime != null
            ? formatSimClock(m.simTime).slice(0, 5)
            : new Date(m.timestamp).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false });
          const isDeleted = Boolean(m.deletedForEveryone);
          const hasPhoto = Boolean(m.photoUrl || isImageFile(m.fileUrl, m.fileName));
          const hasVideo = !m.photoUrl && !isImageFile(m.fileUrl, m.fileName) && Boolean(m.videoUrl || isVideoFile(m.fileUrl, m.fileName));

          return (
            <div key={m.id} className="flex flex-col items-start w-full">
              <div className="flex items-center gap-1.5 mb-1 px-1 truncate max-w-[85%]">
                <span className={`text-[11.5px] font-medium truncate ${isMine ? 'text-sky-300' : 'opacity-75'}`}>
                  {senderLabel} {isMine && <span className="text-[10px] text-sky-400 font-normal ml-0.5">[Вы]</span>}
                </span>
                {m.taskLabel && (
                  <span className="text-[10px] num px-1.5 py-0.2 rounded font-mono text-sky-400 bg-sky-950/60 border border-sky-800/40 shrink-0">
                    [{m.taskLabel}]
                  </span>
                )}
              </div>

              <div
                className={`max-w-[85%] rounded-2xl text-[13.5px] shadow-sm flex flex-col gap-1 select-text cursor-pointer transition-all ${
                  hasPhoto || hasVideo
                    ? m.text ? 'p-1.5 pb-2' : 'p-1 pb-1.5'
                    : 'px-3.5 py-2.5'
                } ${
                  isMine
                    ? 'bg-blue-600/35 border border-sky-400/50 text-white shadow-md shadow-blue-950/40'
                    : 'bg-[var(--surface-3)] border border-white/5 text-[var(--text)]'
                }`}
                onContextMenu={e => handleContextMenu(e, m)}
                onTouchStart={e => handleTouchStart(e, m)}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                title="Правая кнопка / долгое нажатие: реакции, редактировать, удалить"
              >
                {isDeleted ? (
                  <div className="italic text-white/50 text-[12.5px] flex items-center gap-1.5 py-0.5 px-2">
                    <Trash2 className="w-3.5 h-3.5 shrink-0 opacity-60" />
                    <span>Сообщение удалено</span>
                  </div>
                ) : (
                  <>
                    {/* 1. Изображение без навязчивой нижней плашки и двойных рамок */}
                    {hasPhoto && (() => {
                      const imgUrl = m.photoUrl || m.fileUrl!;
                      return (
                        <div className="relative group max-w-sm rounded-lg overflow-hidden">
                          <img
                            src={imgUrl}
                            alt="Фото"
                            className="max-h-80 w-full object-cover rounded-lg cursor-pointer hover:opacity-95 transition-opacity block"
                            onClick={e => { e.stopPropagation(); setEnlargedPhoto(imgUrl); }}
                          />
                        </div>
                      );
                    })()}

                    {/* 2. Видео без нижней плашки */}
                    {hasVideo && (() => {
                      const vidUrl = m.videoUrl || m.fileUrl!;
                      return (
                        <div className="rounded-lg overflow-hidden max-w-[340px]">
                          <video
                            src={vidUrl}
                            controls
                            preload="metadata"
                            className="max-h-80 w-full object-contain rounded-lg bg-black/40 block"
                            onClick={e => e.stopPropagation()}
                          />
                        </div>
                      );
                    })()}

                    {/* 3. Обычный документ (не картинка и не видео) */}
                    {m.fileUrl && !isImageFile(m.fileUrl, m.fileName) && !isVideoFile(m.fileUrl, m.fileName) && (
                      <a
                        href={m.fileUrl}
                        download={m.fileName || 'file'}
                        className="flex items-center gap-2.5 p-2.5 rounded-lg bg-black/15 hover:bg-black/25 transition-colors border border-white/10 mt-0.5 max-w-[320px] text-inherit no-underline"
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={e => e.stopPropagation()}
                      >
                        <FileText className="w-6 h-6 shrink-0 opacity-80" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] font-medium truncate">{m.fileName || 'Документ'}</div>
                          {m.fileSize && <div className="text-[10px] opacity-70 num">{formatFileSize(m.fileSize)}</div>}
                        </div>
                        <Download className="w-4 h-4 shrink-0 opacity-70" />
                      </a>
                    )}

                    {m.audioUrl && (
                      <VoiceMessageBubble
                        id={m.id}
                        audioUrl={m.audioUrl}
                        duration={m.audioDuration}
                        transcription={m.transcription}
                        onSaveTranscription={onSetTranscription}
                        senderRole={m.senderRole}
                        senderName={m.senderName}
                      />
                    )}

                    {m.text && <p className="leading-snug break-words whitespace-pre-wrap px-1 pt-0.5">{m.text}</p>}
                  </>
                )}

                <div className="flex items-center justify-end gap-1.5 text-[10px] opacity-70 num self-end px-1 mt-0.5">
                  <span>{time}</span>
                  {m.edited && <span className="text-[9.5px] opacity-75">(ред.)</span>}
                  {isMine && (
                    m.read ? (
                      <span title="Прочитано (2 галки)"><CheckCheck className="w-3.5 h-3.5 text-sky-400 shrink-0" /></span>
                    ) : (
                      <span title="Доставлено (1 галка)"><Check className="w-3.5 h-3.5 opacity-65 text-slate-300 shrink-0" /></span>
                    )
                  )}
                </div>
              </div>

              {/* Реакции под сообщением */}
              {!isDeleted && m.reactions && Object.keys(m.reactions).some(k => (m.reactions![k] || []).length > 0) && (
                <div className="flex items-center flex-wrap gap-1 mt-1 px-1">
                  {Object.entries(m.reactions).map(([emoji, uids]) => {
                    if (!uids || uids.length === 0) return null;
                    const reactedByMe = uids.some(id => id === currentUserId || (Boolean(currentUser?.id) && id === currentUser?.id));
                    return (
                      <button
                        key={emoji}
                        type="button"
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] border transition-all ${
                          reactedByMe
                            ? 'bg-sky-500/25 border-sky-400/60 text-white font-medium shadow-sm'
                            : 'bg-black/25 border-white/10 text-white/80 hover:bg-black/35 hover:border-white/20'
                        }`}
                        onClick={e => {
                          e.stopPropagation();
                          onToggleReaction?.(m.id, emoji as any);
                        }}
                        title={reactedByMe ? 'Убрать реакцию' : 'Поставить реакцию'}
                      >
                        <span>{emoji}</span>
                        <span className="num text-[11px] font-semibold">{uids.length}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        {messages.length === 0 && (
          <div className="h-full flex items-center justify-center text-center opacity-60 text-[13px]">
            Нет сообщений в этом диалоге
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Ошибки загрузки файлов */}
      {fileError && (
        <div className="px-3 py-1.5 text-[12px] text-red-400 bg-red-950/40 border-t border-red-800/40 flex items-center justify-between">
          <span>{fileError}</span>
          <button type="button" onClick={() => setFileError(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Превью вложений перед отправкой */}
      {(selectedPhoto || selectedVideo || selectedFile || voice.recordedVoice) && (
        <div className="p-2.5 border-t flex flex-wrap items-center gap-3" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
          {selectedPhoto && (
            <div className="relative">
              <img src={selectedPhoto} alt="Превью фото" className="w-14 h-14 object-cover rounded border" />
              <button
                type="button"
                className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full p-0.5"
                onClick={() => setSelectedPhoto(null)}
                aria-label="Удалить прикрепленное фото"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {selectedVideo && (
            <div className="relative flex items-center gap-2 p-1.5 bg-black/20 rounded border">
              <Video className="w-5 h-5 opacity-70" />
              <span className="text-[12px] max-w-[140px] truncate">{selectedVideo.name}</span>
              <button
                type="button"
                className="bg-red-600 text-white rounded-full p-0.5 ml-1"
                onClick={() => setSelectedVideo(null)}
                aria-label="Удалить прикрепленное видео"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {selectedFile && !selectedPhoto && isImageFile(selectedFile.url, selectedFile.name) && (
            <div className="relative">
              <img src={selectedFile.url} alt="Превью фото" className="w-14 h-14 object-cover rounded-lg border border-neutral-700" />
              <button
                type="button"
                className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full p-0.5"
                onClick={() => setSelectedFile(null)}
                aria-label="Удалить прикрепленное фото"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {selectedFile && (!isImageFile(selectedFile.url, selectedFile.name) || selectedPhoto) && (
            <div className="relative flex items-center gap-2 p-1.5 bg-black/20 rounded border">
              <FileText className="w-5 h-5 opacity-70" />
              <div className="flex flex-col text-[11px] max-w-[140px]">
                <span className="truncate">{selectedFile.name}</span>
                <span className="num opacity-60">{formatFileSize(selectedFile.size)}</span>
              </div>
              <button
                type="button"
                className="bg-red-600 text-white rounded-full p-0.5 ml-1"
                onClick={() => setSelectedFile(null)}
                aria-label="Удалить прикрепленный файл"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {voice.recordedVoice && (
            <div className="relative flex items-center gap-2 p-1.5 bg-black/20 rounded border">
              <AudioMessagePlayer src={voice.recordedVoice.audioUrl} duration={voice.recordedVoice.duration} />
              {voice.transcription && (
                <span className="text-[11px] italic opacity-80 max-w-[150px] truncate" title={voice.transcription}>
                  🎙️ {voice.transcription}
                </span>
              )}
              <button
                type="button"
                className="bg-red-600 text-white rounded-full p-0.5 ml-1"
                onClick={voice.clearRecordedVoice}
                aria-label="Удалить записанное голосовое"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Режим редактирования сообщения */}
      {editingMessage && (
        <div className="px-3 py-2 bg-blue-950/60 border-t border-blue-800/40 flex items-center justify-between text-[12px] text-blue-200 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Edit3 className="w-4 h-4 text-sky-400 shrink-0" />
            <span className="truncate">Редактирование: «{editingMessage.text || 'сообщение'}»</span>
          </div>
          <button
            type="button"
            className="p-1 hover:text-white rounded ml-2"
            onClick={cancelEditing}
            title="Отменить редактирование"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Поле ввода */}
      <div className="p-3 border-t shrink-0 flex items-center gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
        <input
          type="file"
          ref={photoInputRef}
          accept="image/*"
          className="hidden"
          onChange={handlePhotoSelect}
        />
        <input
          type="file"
          ref={videoInputRef}
          accept="video/*"
          className="hidden"
          onChange={handleVideoSelect}
        />
        <input
          type="file"
          ref={fileInputRef}
          accept="*/*"
          className="hidden"
          onChange={handleDocSelect}
        />

        {voice.isRecording ? (
          <div className="flex-1 flex items-center gap-2 px-3 py-1.5 bg-red-950/40 border border-red-800/60 rounded-lg min-w-0 animate-fade-in" style={{ height: 40 }}>
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
            <span className="num font-semibold text-[13px] text-red-400 shrink-0">
              {Math.floor(voice.recordingSeconds / 60)}:{(voice.recordingSeconds % 60) < 10 ? '0' : ''}{voice.recordingSeconds % 60}
            </span>
            <span className="text-[12px] opacity-80 truncate italic flex-1">
              {voice.transcription || 'Говорите (распознавание речи активно)…'}
            </span>
            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0 text-neutral-400 hover:text-red-400"
              style={{ width: 32, height: 32 }}
              onClick={voice.cancelRecording}
              title="Отменить запись"
              aria-label="Отменить запись"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-primary ui-btn-icon shrink-0"
              style={{ width: 32, height: 32 }}
              onClick={handleFinishVoiceAndSend}
              title="Отправить голосовое"
              aria-label="Отправить голосовое"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <>
            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0"
              style={{ width: 36, height: 36 }}
              onClick={() => photoInputRef.current?.click()}
              disabled={photoCompressing || fileLoading}
              title="Прикрепить фото"
              aria-label="Прикрепить фото"
            >
              <Camera className="w-4 h-4" />
            </button>

            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0"
              style={{ width: 36, height: 36 }}
              onClick={() => videoInputRef.current?.click()}
              disabled={photoCompressing || fileLoading}
              title="Прикрепить видео"
              aria-label="Прикрепить видео"
            >
              <Video className="w-4 h-4" />
            </button>

            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0"
              style={{ width: 36, height: 36 }}
              onClick={() => fileInputRef.current?.click()}
              disabled={photoCompressing || fileLoading}
              title="Прикрепить файл или документ"
              aria-label="Прикрепить файл"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <input
              ref={inputRef}
              type="text"
              className="ui-input flex-1 text-[13.5px] py-2"
              style={{ height: 40 }}
              placeholder={editingMessage ? 'Редактирование…' : photoCompressing ? 'Сжатие фото…' : fileLoading ? 'Загрузка файла…' : 'Сообщение…'}
              value={inputText}
              onChange={e => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={photoCompressing || fileLoading}
            />

            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0 text-white hover:text-white/80"
              style={{ width: 36, height: 36 }}
              onClick={() => voice.startRecording()}
              disabled={photoCompressing || fileLoading}
              title="Записать голосовое с авто-расшифровкой"
              aria-label="Записать голосовое"
            >
              <Mic className="w-4 h-4" />
            </button>

            <button
              type="button"
              className="ui-btn ui-btn-primary ui-btn-icon shrink-0"
              style={{ width: 40, height: 40 }}
              onClick={handleSend}
              disabled={
                (!inputText.trim() && !selectedPhoto && !selectedVideo && !selectedFile && !voice.recordedVoice) ||
                photoCompressing ||
                fileLoading
              }
              title="Отправить (Enter)"
              aria-label="Отправить"
            >
              <Send className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div
      className={
        isFullScreen
          ? 'fixed inset-0 z-50 flex flex-col bg-[var(--surface)] text-[var(--text)]'
          : 'ui-panel absolute right-[396px] top-3 bottom-3 w-[420px] max-w-[calc(100vw-420px)] z-30 flex flex-col overflow-hidden shadow-2xl animate-fade-in'
      }
      style={{
        boxShadow: isFullScreen ? undefined : '0 8px 32px rgba(0,0,0,0.36)'
      }}
      role="region"
      aria-label="LineTime: мессенджер смены"
    >
      {/* Главная шапка */}
      <div className="px-4 py-3 border-b flex items-center justify-between shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
        <div className="flex items-center gap-3 min-w-0">
          {isFullScreen && (
            <button
              type="button"
              className="ui-btn flex items-center gap-1.5 px-3 py-1 text-[12.5px]"
              onClick={onClose}
              title="Вернуться к карте перрона"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Вернуться на карту</span>
            </button>
          )}

          <div className="flex items-center gap-2">
            <span className="font-bold text-[15px] tracking-tight">LineTime</span>
            <span className="text-[12px] opacity-75">· Мессенджер смены</span>
            <span className="ui-tag num text-[11px]">Онлайн: {onlineCount}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            className="ui-btn ui-btn-icon"
            onClick={toggleFullScreen}
            title={isFullScreen ? 'Свернуть в окно' : 'Развернуть на весь экран'}
            aria-label={isFullScreen ? 'Свернуть в окно' : 'Развернуть на весь экран'}
          >
            {isFullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            className="ui-btn ui-btn-icon"
            onClick={onClose}
            title="Закрыть"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Основной контент */}
      {isAuthed === false ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-[var(--surface)] select-none">
          <div
            className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4 border shadow-inner"
            style={{
              background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
              borderColor: 'color-mix(in srgb, var(--accent) 30%, transparent)',
              color: 'var(--accent)'
            }}
          >
            <Lock className="w-8 h-8" />
          </div>
          <h3 className="text-base font-bold mb-1.5" style={{ color: 'var(--text-bright)' }}>
            Требуется вход в смену
          </h3>
          <p className="text-[13px] opacity-70 max-w-xs mb-6 leading-relaxed">
            Чтобы пользоваться корпоративным мессенджером LineTime, необходимо войти в смену на сервере.
          </p>
          {onRequireLogin && (
            <button
              type="button"
              className="ui-btn ui-btn-primary px-5 py-2.5 font-semibold text-[13px] shadow-lg flex items-center gap-2"
              onClick={onRequireLogin}
            >
              Войти в смену
            </button>
          )}
        </div>
      ) : isFullScreen ? (
        /* Двухколоночный полноэкранный вид */
        <div className="flex-1 flex min-h-0 overflow-hidden divide-x" style={{ borderColor: 'var(--border)' }}>
          <div className="w-80 md:w-96 flex flex-col shrink-0 min-h-0">
            {ContactsList}
          </div>
          <div className="flex-1 flex flex-col min-h-0">
            {ChatFeed}
          </div>
        </div>
      ) : (
        /* Оконный режим */
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {!activeContact ? ContactsList : ChatFeed}
        </div>
      )}

      {/* Контекстное меню сообщения */}
      {contextMenu && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs select-none"
          onClick={() => setContextMenu(null)}
        >
          <div
            className="bg-[var(--surface-2)] border border-white/15 rounded-xl shadow-2xl p-2 min-w-[210px] flex flex-col gap-1 animate-in fade-in zoom-in-95 duration-100"
            style={{
              position: 'fixed',
              left: Math.min(Math.max(16, contextMenu.x), window.innerWidth - 230),
              top: Math.min(Math.max(16, contextMenu.y), window.innerHeight - 220)
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Реакции: 👍, 👎, 👌 */}
            {!contextMenu.message.deletedForEveryone && (
              <div className="flex items-center justify-around p-1 border-b border-white/10 pb-1.5 mb-1">
                {(['👍', '👎', '👌'] as const).map(emoji => {
                  const hasReaction = (contextMenu.message.reactions?.[emoji] || []).some(id => id === currentUserId || (Boolean(currentUser?.id) && id === currentUser?.id));
                  return (
                    <button
                      key={emoji}
                      type="button"
                      className={`text-[20px] p-1.5 rounded-lg hover:bg-white/15 active:scale-125 transition-all ${
                        hasReaction ? 'bg-sky-500/30 ring-1 ring-sky-400' : ''
                      }`}
                      onClick={() => {
                        onToggleReaction?.(contextMenu.message.id, emoji);
                        setContextMenu(null);
                      }}
                      title={`Реакция ${emoji}`}
                    >
                      {emoji}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Редактировать (только для автора) */}
            {(() => {
              const msg = contextMenu.message;
              const isMine = msg.senderId === currentUserId
                || (Boolean(currentUser?.id) && msg.senderId === currentUser?.id)
                || (Boolean(currentUser?.name) && Boolean(msg.senderName) && msg.senderName.trim().toLowerCase() === currentUser?.name.trim().toLowerCase())
                || (currentUserId === 'desk' && (msg.senderRole === 'DISPATCHER' || msg.senderRole === 'SHIFT_LEAD'))
                || (Boolean(currentUser?.role) && (currentUser?.role === 'DISPATCHER' || currentUser?.role === 'SHIFT_LEAD') && (msg.senderRole === 'DISPATCHER' || msg.senderRole === 'SHIFT_LEAD'));

              if (isMine && !msg.deletedForEveryone) {
                return (
                  <button
                    type="button"
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] rounded-lg text-left hover:bg-white/10 text-neutral-100 transition-colors"
                    onClick={() => startEditing(msg)}
                  >
                    <Edit3 className="w-4 h-4 text-sky-400 shrink-0" />
                    <span>Редактировать</span>
                  </button>
                );
              }
              return null;
            })()}

            {/* Удалить у себя */}
            <button
              type="button"
              className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] rounded-lg text-left hover:bg-white/10 text-neutral-200 transition-colors"
              onClick={() => {
                onDeleteMessage?.(contextMenu.message.id, 'for_me');
                setContextMenu(null);
              }}
            >
              <Trash2 className="w-4 h-4 opacity-75 shrink-0" />
              <span>Удалить у себя</span>
            </button>

            {/* Удалить у всех (если автор или диспетчер/нач смены) */}
            {(() => {
              const msg = contextMenu.message;
              const isMine = msg.senderId === currentUserId
                || (Boolean(currentUser?.id) && msg.senderId === currentUser?.id)
                || (Boolean(currentUser?.name) && Boolean(msg.senderName) && msg.senderName.trim().toLowerCase() === currentUser?.name.trim().toLowerCase())
                || (currentUserId === 'desk' && (msg.senderRole === 'DISPATCHER' || msg.senderRole === 'SHIFT_LEAD'))
                || (Boolean(currentUser?.role) && (currentUser?.role === 'DISPATCHER' || currentUser?.role === 'SHIFT_LEAD') && (msg.senderRole === 'DISPATCHER' || msg.senderRole === 'SHIFT_LEAD'));
              const canDeleteEveryone = isMine || currentUserId === 'desk' || currentUser?.role === 'DISPATCHER' || currentUser?.role === 'SHIFT_LEAD';

              if (canDeleteEveryone && !msg.deletedForEveryone) {
                return (
                  <button
                    type="button"
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] rounded-lg text-left hover:bg-red-500/20 text-red-400 transition-colors"
                    onClick={() => {
                      onDeleteMessage?.(msg.id, 'for_everyone');
                      setContextMenu(null);
                    }}
                  >
                    <Trash2 className="w-4 h-4 text-red-400 shrink-0" />
                    <span>Удалить у всех</span>
                  </button>
                );
              }
              return null;
            })()}
          </div>
        </div>
      )}

      {/* Лайтбокс фото */}
      {enlargedPhoto && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setEnlargedPhoto(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh]">
            <img src={enlargedPhoto} alt="Полный размер" className="max-w-full max-h-[90vh] object-contain rounded-lg" />
            <button
              type="button"
              className="absolute -top-3 -right-3 bg-neutral-800 text-white p-2 rounded-full border border-neutral-700"
              onClick={() => setEnlargedPhoto(null)}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
