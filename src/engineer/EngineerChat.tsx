import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Check,
  CheckCheck,
  Trash2,
  ChevronDown,
  ChevronRight,
  Radio,
  Archive,
  Shield,
  Headphones,
  User,
  Search,
  Edit3
} from 'lucide-react';
import { ArchivedChatSummary, ChatAttachmentPayload, ChatContact, ChatMessage, ChatRole } from '../types/chat';
import { formatContactLabel, formatFileSize, isImageFile, isVideoFile, readFileAsDataUrl } from '../services/lineTime';
import { compressImage } from '../services/imageCompression';
import { AudioMessagePlayer } from '../components/AudioMessagePlayer';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';

interface EngineerChatProps {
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
  currentWorkerId: string;
  currentUser?: { id: string; name: string; role: ChatRole };
  archive?: ArchivedChatSummary[];
}

export const EngineerChat: React.FC<EngineerChatProps> = ({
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
  currentWorkerId,
  currentUser,
  archive = []
}) => {
  const [inputText, setInputText] = useState('');
  const [selectedPhoto, setSelectedPhoto] = useState<string | null>(null);
  const [selectedVideo, setSelectedVideo] = useState<{ url: string; name: string } | null>(null);
  const [selectedFile, setSelectedFile] = useState<{ url: string; name: string; size: number } | null>(null);
  const [photoCompressing, setPhotoCompressing] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [enlargedPhoto, setEnlargedPhoto] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  // Контекстное меню и режим редактирования
  const [contextMenu, setContextMenu] = useState<{ message: ChatMessage; x: number; y: number } | null>(null);
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Выпадающий список каналов и режим «Архив»
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isColleaguesOpen, setIsColleaguesOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'chat' | 'archive'>('chat');
  const [archiveSearch, setArchiveSearch] = useState('');
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const voice = useVoiceRecorder();

  // Каналы и группы для инженера
  const leadContact = useMemo(() => contacts.find(c => c.id === 'lead' || c.role === 'SHIFT_LEAD'), [contacts]);
  const deskContact = useMemo(() => contacts.find(c => c.id === 'desk'), [contacts]);
  const brigadeContact = useMemo(() => contacts.find(c => c.isBrigade), [contacts]);
  const colleagues = useMemo(
    () => contacts.filter(c => c.role === 'ENGINEER' && !c.isBrigade && c.id !== currentWorkerId),
    [contacts, currentWorkerId]
  );
  const allContact = useMemo(() => contacts.find(c => c.id === 'all'), [contacts]);

  // Закрытие выпадающего списка по клику вне
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    if (isDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isDropdownOpen]);

  // При первом открытии, если контакт не выбран, открываем Диспетчерскую по умолчанию
  useEffect(() => {
    if (!activeContactId && viewMode === 'chat') {
      onSelectContact('desk');
    }
  }, [activeContactId, onSelectContact, viewMode]);

  useEffect(() => {
    if (viewMode === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, activeContactId, viewMode]);

  // Закрытие контекстного меню, отмена редактирования и закрытие фото по Escape
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (enlargedPhoto) {
          setEnlargedPhoto(null);
        } else if (contextMenu) {
          setContextMenu(null);
        } else if (editingMessage) {
          cancelEditing();
        } else if (isDropdownOpen) {
          setIsDropdownOpen(false);
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [enlargedPhoto, contextMenu, editingMessage, isDropdownOpen]);

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileError(null);
    try {
      setPhotoCompressing(true);
      const compressed = await compressImage(file, 1280, 0.75);
      setSelectedPhoto(compressed);
    } catch (err) {
      console.error('Ошибка при сжатии фото', err);
      setFileError('Не удалось загрузить фото');
    } finally {
      setPhotoCompressing(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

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
      console.error('Ошибка при чтении видео', err);
      setFileError('Не удалось загрузить видео');
    } finally {
      setFileLoading(false);
      if (videoInputRef.current) videoInputRef.current.value = '';
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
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
      console.error('Ошибка при чтении файла', err);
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
    if (editingMessage) {
      const trimmed = inputText.trim();
      if (trimmed && onEditMessage) {
        onEditMessage(editingMessage.id, trimmed);
      }
      setEditingMessage(null);
      setInputText('');
      return;
    }

    const target = activeContactId || 'desk';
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

    onSendMessage(target, text, payload);
    setInputText('');
    setSelectedPhoto(null);
    setSelectedVideo(null);
    setSelectedFile(null);
    voice.clearRecordedVoice();
    setFileError(null);
  };

  const handleFinishVoiceAndSend = async () => {
    const target = activeContactId || 'desk';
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

    onSendMessage(target, text, payload);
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

  const filteredArchive = useMemo(() => {
    const q = archiveSearch.trim().toLowerCase();
    if (!q) return archive;
    return archive.filter(a =>
      a.title.toLowerCase().includes(q) ||
      (a.subtitle && a.subtitle.toLowerCase().includes(q)) ||
      (a.taskLabel && a.taskLabel.toLowerCase().includes(q)) ||
      (a.lastMessageText && a.lastMessageText.toLowerCase().includes(q))
    );
  }, [archive, archiveSearch]);

  const currentChannelTitle = useMemo(() => {
    if (viewMode === 'archive') return 'Архив';
    if (activeContactId === 'desk') return 'Диспетчерская';
    if (activeContactId === 'all') return 'Общий эфир';
    if (activeContactId?.startsWith('stand_')) {
      const stand = activeContact?.stand || activeContactId.split('_')[1];
      return `Ст. ${stand}`;
    }
    if (brigadeContact && activeContactId === brigadeContact.id) return 'Бригада';
    if (activeContact) return activeContact.name.split(' ')[0] || activeContact.name;
    return 'Общий эфир';
  }, [activeContact, activeContactId, brigadeContact, viewMode]);

  const standContacts = useMemo(() => {
    return contacts.filter(c => c.id.startsWith('stand_'));
  }, [contacts]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col md:max-w-[520px] md:mx-auto"
      style={{ background: 'var(--surface)', color: 'var(--text)' }}
      role="dialog"
      aria-label="Чат с диспетчером"
    >
      {/* Шапка чата */}
      <div className="px-4 py-3 border-b flex items-center justify-between shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            className="ui-btn ui-btn-icon shrink-0"
            onClick={onClose}
            aria-label="Закрыть чат"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <div className="min-w-0">
            <div className="text-[14.5px] font-semibold flex items-center gap-1.5 leading-tight truncate">
              {viewMode === 'archive' ? (
                <>
                  <Archive className="w-4 h-4 text-purple-400 shrink-0" />
                  <span className="truncate">Архив чатов</span>
                  <span className="num text-[11px] px-1.5 py-0.2 rounded font-semibold bg-purple-900/50 text-purple-200">
                    {archive.length}
                  </span>
                </>
              ) : activeContact ? (
                <>
                  <span className="truncate">{formatContactLabel(activeContact)}</span>
                  {activeContact.currentTaskLabel && (
                    <span className="ui-tag num text-[10px] px-1.5 py-0.2 rounded font-mono font-semibold bg-sky-500/20 text-sky-300 shrink-0">
                      [{activeContact.currentTaskLabel}]
                    </span>
                  )}
                  {activeContact.isOnline && (
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: 'var(--ok)' }} />
                  )}
                </>
              ) : (
                'Общий эфир смены'
              )}
            </div>
            <div className="text-[11.5px] opacity-75 truncate">
              {viewMode === 'archive'
                ? 'История завершённых диалогов и вызовов'
                : activeContact?.id === 'all'
                ? 'Общий канал смены'
                : (activeContact?.id === 'desk' || activeContactId === 'desk')
                ? 'Связь с диспетчерской ОТО'
                : activeContact?.id.startsWith('stand_')
                ? `Связь с диспетчерской (стоянка ${activeContact.stand || '—'})`
                : brigadeContact && activeContact?.id === brigadeContact.id
                ? 'Групповой чат назначенной бригады'
                : 'Сообщения смены'}
            </div>
          </div>
        </div>

        {/* Выпадающий список выбора каналов */}
        <div className="relative" ref={dropdownRef}>
          <button
            type="button"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium border transition-colors shadow-sm"
            style={{
              background: 'var(--surface-3)',
              borderColor: 'var(--border)',
              color: 'var(--text)'
            }}
            onClick={() => setIsDropdownOpen(v => !v)}
            aria-expanded={isDropdownOpen}
            title="Выбор чата или архива"
          >
            {viewMode === 'archive' ? (
              <Archive className="w-3.5 h-3.5 text-purple-400 shrink-0" />
            ) : (activeContactId === 'desk' || activeContactId?.startsWith('stand_')) ? (
              <Headphones className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            ) : brigadeContact && activeContactId === brigadeContact.id ? (
              <Users className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : activeContactId === 'all' ? (
              <Radio className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            ) : (
              <User className="w-3.5 h-3.5 text-sky-300 shrink-0" />
            )}
            <span className="truncate max-w-[105px]">{currentChannelTitle}</span>
            <ChevronDown className={`w-3.5 h-3.5 opacity-60 transition-transform ${isDropdownOpen ? 'rotate-180' : ''}`} />
          </button>

          {isDropdownOpen && (
            <div
              className="absolute top-full right-0 mt-1.5 w-[290px] rounded-xl border shadow-2xl p-1.5 z-50 text-[13px] divide-y space-y-1"
              style={{
                background: 'var(--surface-2)',
                borderColor: 'var(--border)',
                color: 'var(--text)'
              }}
            >
              <div className="space-y-0.5">
                {/* 1. Диспетчерская ОТО (всегда доступна инженеру) */}
                <button
                  type="button"
                  className={`w-full flex items-center justify-between p-2 rounded-lg text-left transition-colors ${activeContactId === 'desk' && viewMode === 'chat' ? 'bg-white/15 font-semibold' : 'hover:bg-white/5'}`}
                  onClick={() => {
                    setViewMode('chat');
                    onSelectContact('desk');
                    setIsDropdownOpen(false);
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Headphones className="w-4 h-4 text-sky-400 shrink-0" />
                    <span className="truncate">Диспетчерская ОТО</span>
                  </div>
                  {deskContact && deskContact.unreadCount > 0 && (
                    <span className="num px-1.5 py-0.2 rounded-full text-[10px] font-bold text-white bg-sky-500 shrink-0">
                      {deskContact.unreadCount}
                    </span>
                  )}
                </button>

                {/* 2. Общий эфир (всегда доступен) */}
                <button
                  type="button"
                  className={`w-full flex items-center justify-between p-2 rounded-lg text-left transition-colors ${activeContactId === 'all' && viewMode === 'chat' ? 'bg-white/15 font-semibold' : 'hover:bg-white/5'}`}
                  onClick={() => {
                    setViewMode('chat');
                    onSelectContact('all');
                    setIsDropdownOpen(false);
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Radio className="w-4 h-4 text-indigo-400 shrink-0" />
                    <span className="truncate">Общий эфир смены</span>
                  </div>
                  {allContact && allContact.unreadCount > 0 && (
                    <span className="num px-1.5 py-0.2 rounded-full text-[10px] font-bold text-white bg-sky-500 shrink-0">
                      {allContact.unreadCount}
                    </span>
                  )}
                </button>

                {/* 2. Стоянки инженера: связь с диспетчерской только при назначении на стоянку */}
                {standContacts.map(sc => (
                  <button
                    key={sc.id}
                    type="button"
                    className={`w-full flex items-center justify-between p-2 rounded-lg text-left transition-colors ${activeContactId === sc.id && viewMode === 'chat' ? 'bg-white/15 font-semibold' : 'hover:bg-white/5'}`}
                    onClick={() => {
                      setViewMode('chat');
                      onSelectContact(sc.id);
                      setIsDropdownOpen(false);
                    }}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Headphones className="w-4 h-4 text-sky-400 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">Стоянка {sc.stand} · Диспетчерская</div>
                        {sc.currentTaskLabel && (
                          <div className="text-[10px] num text-sky-300 truncate font-mono">[{sc.currentTaskLabel}]</div>
                        )}
                      </div>
                    </div>
                    {sc.unreadCount > 0 && (
                      <span className="num px-1.5 py-0.2 rounded-full text-[10px] font-bold text-white bg-sky-500 shrink-0">
                        {sc.unreadCount}
                      </span>
                    )}
                  </button>
                ))}

                {/* 3. Динамическая бригада: только если у инженера есть заявка с бригадой > 1 чел */}
                {brigadeContact && (
                  <button
                    type="button"
                    className={`w-full flex items-center justify-between p-2 rounded-lg text-left transition-colors ${activeContactId === brigadeContact.id && viewMode === 'chat' ? 'bg-white/15 font-semibold' : 'hover:bg-white/5'}`}
                    onClick={() => {
                      setViewMode('chat');
                      onSelectContact(brigadeContact.id);
                      setIsDropdownOpen(false);
                    }}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Users className="w-4 h-4 text-emerald-400 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">Бригада</div>
                        {brigadeContact.currentTaskLabel && (
                          <div className="text-[10px] num text-emerald-300 truncate font-mono">[{brigadeContact.currentTaskLabel}]</div>
                        )}
                      </div>
                    </div>
                    {brigadeContact.unreadCount > 0 && (
                      <span className="num px-1.5 py-0.2 rounded-full text-[10px] font-bold text-white bg-sky-500 shrink-0">
                        {brigadeContact.unreadCount}
                      </span>
                    )}
                  </button>
                )}

                {/* 4. Коллега (выпадающий список) — другим работникам писать можно */}
                <div>
                  <button
                    type="button"
                    className="w-full flex items-center justify-between p-2 rounded-lg text-left hover:bg-white/5 transition-colors"
                    onClick={() => setIsColleaguesOpen(v => !v)}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <User className="w-4 h-4 text-sky-300 shrink-0" />
                      <span className="truncate">Коллега</span>
                      <span className="text-[11px] opacity-60">({colleagues.length})</span>
                    </div>
                    <ChevronRight className={`w-3.5 h-3.5 opacity-60 transition-transform ${isColleaguesOpen ? 'rotate-90' : ''}`} />
                  </button>

                  {isColleaguesOpen && (
                    <div className="pl-4 pr-1 py-1 max-h-48 overflow-y-auto space-y-1">
                      {colleagues.map(c => {
                        const isSelected = activeContactId === c.id && viewMode === 'chat';
                        return (
                          <button
                            key={c.id}
                            type="button"
                            className={`w-full flex items-center justify-between p-1.5 rounded-md text-left transition-colors ${isSelected ? 'bg-white/20 font-semibold' : 'hover:bg-white/10'}`}
                            onClick={() => {
                              setViewMode('chat');
                              onSelectContact(c.id);
                              setIsDropdownOpen(false);
                            }}
                          >
                            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${c.isOnline ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                              <span className="text-[12px] truncate">{c.name}</span>
                              {c.currentTaskLabel && (
                                <span className="ui-tag num text-[9.5px] px-1 py-0.1 bg-sky-500/20 text-sky-300 font-semibold shrink-0 font-mono">
                                  [{c.currentTaskLabel}]
                                </span>
                              )}
                            </div>
                            {c.unreadCount > 0 && (
                              <span className="num px-1 py-0.1 rounded-full text-[9px] font-bold text-white bg-sky-500 ml-1 shrink-0">
                                {c.unreadCount}
                              </span>
                            )}
                          </button>
                        );
                      })}
                      {colleagues.length === 0 && (
                        <div className="text-[11px] opacity-50 px-2 py-1">Нет коллег на смене</div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* 5. Единый архив */}
              <div className="pt-1">
                <button
                  type="button"
                  className={`w-full flex items-center justify-between p-2 rounded-lg text-left transition-colors ${viewMode === 'archive' ? 'bg-purple-500/20 text-purple-200 font-semibold' : 'hover:bg-white/5 opacity-80'}`}
                  onClick={() => {
                    setViewMode('archive');
                    setIsDropdownOpen(false);
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Archive className="w-4 h-4 text-purple-400 shrink-0" />
                    <span className="truncate">Единый архив</span>
                  </div>
                  <span className="num text-[11px] opacity-75">({archive.length})</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Баннер архивного чата */}
      {archive?.some(a => a.id === activeContactId) && (
        <div className="px-3 py-1.5 bg-purple-950/40 border-b border-purple-800/40 text-[11.5px] text-purple-200 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-1.5">
            <Archive className="w-3.5 h-3.5 text-purple-400" />
            <span>Чат в едином архиве (хранился неделю в активе).</span>
          </div>
        </div>
      )}

      {/* Ошибки загрузки файлов */}
      {fileError && (
        <div className="px-3 py-1.5 text-[12px] text-red-400 bg-red-950/40 border-b border-red-800/40 flex items-center justify-between">
          <span>{fileError}</span>
          <button type="button" onClick={() => setFileError(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Отображение либо Архива (последние 100), либо ленты сообщений */}
      {viewMode === 'archive' ? (
        <div className="flex-1 min-h-0 flex flex-col p-4 bg-[var(--surface)]">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-purple-400" />
              <h3 className="text-[14px] font-semibold">Архив чатов ({archive.length})</h3>
            </div>
            <button
              type="button"
              className="ui-btn ui-btn-sm text-[12px]"
              onClick={() => setViewMode('chat')}
            >
              К текущему чату
            </button>
          </div>

          <div className="relative mb-3">
            <Search className="w-4 h-4 absolute left-3 top-2.5 opacity-50" />
            <input
              type="text"
              className="ui-input w-full pl-9 text-[13px]"
              placeholder="Поиск по архиву, заявке или стоянке…"
              value={archiveSearch}
              onChange={e => setArchiveSearch(e.target.value)}
            />
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto divide-y space-y-1" style={{ borderColor: 'var(--border)' }}>
            {filteredArchive.map(a => {
              const dateStr = new Date(a.timestamp).toLocaleString([], {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
              });
              return (
                <button
                  key={a.id}
                  type="button"
                  className="w-full p-2.5 text-left rounded-lg transition-colors hover:bg-white/5 flex flex-col gap-1"
                  onClick={() => {
                    setViewMode('chat');
                    onSelectContact(a.id);
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold text-[13px] truncate">{a.title}</span>
                      {a.taskLabel && (
                        <span className="ui-tag num text-[9.5px] px-1 py-0.1 bg-sky-500/20 text-sky-300 font-semibold shrink-0 font-mono">
                          [{a.taskLabel}]
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] num opacity-60 shrink-0">{dateStr}</span>
                  </div>

                  {a.subtitle && (
                    <div className="text-[11.5px] opacity-70 truncate">{a.subtitle}</div>
                  )}

                  <div className="flex items-center justify-between text-[11px] opacity-60">
                    <span className="truncate max-w-[85%]">{a.lastMessageText || 'Нет сообщений'}</span>
                    <span className="num font-mono shrink-0">{a.messageCount} сообщ.</span>
                  </div>
                </button>
              );
            })}

            {filteredArchive.length === 0 && (
              <div className="p-8 text-center text-[12.5px] opacity-60">
                {archiveSearch ? 'Ничего не найдено в архиве' : 'Архив чатов пока пуст (до 100 завершённых вызовов)'}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Список сообщений */}
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
            {messages.length === 0 ? (
              <div className="h-full flex items-center justify-center text-center opacity-60 text-[13px] px-6">
                Напишите диспетчеру, отправьте фото/видео дефекта или голосовое сообщение
              </div>
            ) : (
              messages.map(m => {
                const isMine = m.senderId === currentWorkerId
                  || (Boolean(currentUser?.id) && m.senderId === currentUser?.id)
                  || (Boolean(currentUser?.name) && Boolean(m.senderName) && m.senderName.trim().toLowerCase() === currentUser?.name.trim().toLowerCase());
                const senderLabel = formatContactLabel({
                  name: m.senderName,
                  role: m.senderRole,
                  stand: m.stand,
                  tail: m.tail
                });
                const time = new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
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
                              <div className="relative group max-w-sm rounded-xl overflow-hidden">
                                <img
                                  src={imgUrl}
                                  alt="Фото"
                                  className="max-h-72 w-full object-cover rounded-xl cursor-pointer hover:opacity-95 transition-opacity block"
                                  onClick={e => { e.stopPropagation(); setEnlargedPhoto(imgUrl); }}
                                />
                              </div>
                            );
                          })()}

                          {/* 2. Видео без нижней плашки */}
                          {hasVideo && (() => {
                            const vidUrl = m.videoUrl || m.fileUrl!;
                            return (
                              <div className="rounded-xl overflow-hidden max-w-[320px]">
                                <video
                                  src={vidUrl}
                                  controls
                                  preload="metadata"
                                  className="max-h-72 w-full object-contain rounded-xl bg-black/40 block"
                                  onClick={e => e.stopPropagation()}
                                />
                              </div>
                            );
                          })()}

                          {/* 3. Обычный документ */}
                          {m.fileUrl && !isImageFile(m.fileUrl, m.fileName) && !isVideoFile(m.fileUrl, m.fileName) && (
                            <a
                              href={m.fileUrl}
                              download={m.fileName || 'file'}
                              className="flex items-center gap-2.5 p-2 rounded-xl bg-black/15 hover:bg-black/25 transition-colors border border-white/10 mt-0.5 max-w-[280px] text-inherit no-underline"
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
                            <div className="flex flex-col gap-1.5 mt-0.5" onClick={e => e.stopPropagation()}>
                              <AudioMessagePlayer src={m.audioUrl} duration={m.audioDuration} />
                              {m.transcription && (
                                <div className="text-[12px] opacity-95 rounded-lg bg-black/25 px-2.5 py-2 flex items-start gap-2 leading-snug mt-1 border border-white/10 select-text">
                                  <Mic className="w-3.5 h-3.5 shrink-0 mt-0.5 text-sky-400" />
                                  <span className="break-words">{m.transcription}</span>
                                </div>
                              )}
                            </div>
                          )}

                          {m.text && <p className="leading-snug break-words whitespace-pre-wrap px-1 pt-0.5">{m.text}</p>}
                        </>
                      )}

                      <div className="flex items-center justify-end gap-1.5 text-[10px] opacity-75 num self-end px-1 mt-0.5">
                        <span>{time}</span>
                        {m.edited && <span className="text-[9.5px] opacity-75">(ред.)</span>}
                        {isMine && (
                          m.read ? (
                            <span title="Прочитано"><CheckCheck className="w-3.5 h-3.5 text-sky-400 shrink-0" /></span>
                          ) : (
                            <span title="Отправлено"><Check className="w-3 h-3 opacity-60 shrink-0" /></span>
                          )
                        )}
                      </div>
                    </div>

                    {/* Реакции под сообщением */}
                    {!isDeleted && m.reactions && Object.keys(m.reactions).some(k => (m.reactions![k] || []).length > 0) && (
                      <div className="flex items-center flex-wrap gap-1 mt-1 px-1">
                        {Object.entries(m.reactions).map(([emoji, uids]) => {
                          if (!uids || uids.length === 0) return null;
                          const reactedByMe = uids.some(id => id === currentWorkerId || (Boolean(currentUser?.id) && id === currentUser?.id));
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
              })
            )}
            <div ref={messagesEndRef} />
          </div>

      {/* Превью вложений перед отправкой */}
      {(selectedPhoto || selectedVideo || selectedFile || voice.recordedVoice) && (
        <div className="p-2 border-t flex flex-wrap items-center gap-3 shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
          {selectedPhoto && (
            <div className="relative">
              <img src={selectedPhoto} alt="Превью" className="w-14 h-14 object-cover rounded-lg border" />
              <button
                type="button"
                className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full p-1"
                onClick={() => setSelectedPhoto(null)}
                aria-label="Удалить фото"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {selectedVideo && (
            <div className="relative flex items-center gap-2 p-1.5 bg-black/20 rounded-lg border">
              <Video className="w-5 h-5 opacity-70" />
              <span className="text-[12px] max-w-[120px] truncate">{selectedVideo.name}</span>
              <button
                type="button"
                className="bg-red-600 text-white rounded-full p-0.5 ml-1"
                onClick={() => setSelectedVideo(null)}
                aria-label="Удалить видео"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {selectedFile && !selectedPhoto && isImageFile(selectedFile.url, selectedFile.name) && (
            <div className="relative">
              <img src={selectedFile.url} alt="Превью" className="w-14 h-14 object-cover rounded-lg border border-neutral-700" />
              <button
                type="button"
                className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full p-1"
                onClick={() => setSelectedFile(null)}
                aria-label="Удалить фото"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {selectedFile && (!isImageFile(selectedFile.url, selectedFile.name) || selectedPhoto) && (
            <div className="relative flex items-center gap-2 p-1.5 bg-black/20 rounded-lg border">
              <FileText className="w-5 h-5 opacity-70" />
              <div className="flex flex-col text-[11px] max-w-[120px]">
                <span className="truncate">{selectedFile.name}</span>
                <span className="num opacity-60">{formatFileSize(selectedFile.size)}</span>
              </div>
              <button
                type="button"
                className="bg-red-600 text-white rounded-full p-0.5 ml-1"
                onClick={() => setSelectedFile(null)}
                aria-label="Удалить файл"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {voice.recordedVoice && (
            <div className="relative flex items-center gap-2 p-1.5 bg-black/20 rounded-lg border">
              <AudioMessagePlayer src={voice.recordedVoice.audioUrl} duration={voice.recordedVoice.duration} />
              {voice.transcription && (
                <span className="text-[11px] italic opacity-80 max-w-[120px] truncate" title={voice.transcription}>
                  🎙️ {voice.transcription}
                </span>
              )}
              <button
                type="button"
                className="bg-red-600 text-white rounded-full p-0.5 ml-1"
                onClick={voice.clearRecordedVoice}
                aria-label="Удалить голосовое"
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

      {/* Панель ввода */}
      <div className="p-3 border-t shrink-0 flex items-center gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
        <input
          type="file"
          ref={photoInputRef}
          accept="image/*"
          capture="environment"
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
          onChange={handleFileSelect}
        />

        {voice.isRecording ? (
          <div className="flex-1 flex items-center gap-2 px-3 py-1.5 bg-red-950/40 border border-red-800/60 rounded-lg min-w-0" style={{ height: 44 }}>
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
            <span className="num font-semibold text-[13px] text-red-400 shrink-0">
              {Math.floor(voice.recordingSeconds / 60)}:{(voice.recordingSeconds % 60) < 10 ? '0' : ''}{voice.recordingSeconds % 60}
            </span>
            <span className="text-[12px] opacity-80 truncate italic flex-1">
              {voice.transcription || 'Говорите…'}
            </span>
            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0 text-neutral-400 hover:text-red-400"
              style={{ width: 34, height: 34 }}
              onClick={voice.cancelRecording}
              title="Отменить"
              aria-label="Отменить запись"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-primary ui-btn-icon shrink-0"
              style={{ width: 34, height: 34 }}
              onClick={handleFinishVoiceAndSend}
              title="Отправить"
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
              style={{ width: 40, height: 40 }}
              onClick={() => photoInputRef.current?.click()}
              disabled={photoCompressing || fileLoading}
              title="Сделать или прикрепить фото"
              aria-label="Фото"
            >
              <Camera className="w-4 h-4" />
            </button>

            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0"
              style={{ width: 40, height: 40 }}
              onClick={() => videoInputRef.current?.click()}
              disabled={photoCompressing || fileLoading}
              title="Прикрепить видео"
              aria-label="Видео"
            >
              <Video className="w-4 h-4" />
            </button>

            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0"
              style={{ width: 40, height: 40 }}
              onClick={() => fileInputRef.current?.click()}
              disabled={photoCompressing || fileLoading}
              title="Прикрепить файл"
              aria-label="Файл"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <input
              ref={inputRef}
              type="text"
              className="ui-input flex-1 text-[13.5px]"
              style={{ height: 40 }}
              placeholder={editingMessage ? 'Редактирование…' : photoCompressing ? 'Сжатие фото…' : fileLoading ? 'Загрузка…' : 'Текст…'}
              value={inputText}
              onChange={e => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={photoCompressing || fileLoading}
            />

            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0 text-white hover:text-white/80"
              style={{ width: 40, height: 40 }}
              onClick={() => voice.startRecording()}
              disabled={photoCompressing || fileLoading}
              title="Голосовое с расшифровкой"
              aria-label="Голосовое"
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
              title="Отправить"
              aria-label="Отправить"
            >
              <Send className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
      </>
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
                  const hasReaction = (contextMenu.message.reactions?.[emoji] || []).some(id => id === currentWorkerId || (Boolean(currentUser?.id) && id === currentUser?.id));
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
              const isMine = msg.senderId === currentWorkerId
                || (Boolean(currentUser?.id) && msg.senderId === currentUser?.id)
                || (Boolean(currentUser?.name) && Boolean(msg.senderName) && msg.senderName.trim().toLowerCase() === currentUser?.name.trim().toLowerCase());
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

            {/* Удалить у всех (если автор) */}
            {(() => {
              const msg = contextMenu.message;
              const isMine = msg.senderId === currentWorkerId
                || (Boolean(currentUser?.id) && msg.senderId === currentUser?.id)
                || (Boolean(currentUser?.name) && Boolean(msg.senderName) && msg.senderName.trim().toLowerCase() === currentUser?.name.trim().toLowerCase());
              if (isMine && !msg.deletedForEveryone) {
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
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-2"
          onClick={() => setEnlargedPhoto(null)}
        >
          <img src={enlargedPhoto} alt="Полный размер" className="max-w-full max-h-full object-contain rounded-lg" />
          <button
            type="button"
            className="absolute top-4 right-4 bg-neutral-800 text-white p-2 rounded-full"
            onClick={() => setEnlargedPhoto(null)}
          >
            <X className="w-6 h-6" />
          </button>
        </div>
      )}
    </div>
  );
};
