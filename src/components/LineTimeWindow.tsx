import React, { useEffect, useRef, useState } from 'react';
import { Camera, Send, X, ArrowLeft, Users, Search, Check, Maximize2, Minimize2 } from 'lucide-react';
import { ChatContact, ChatMessage } from '../types/chat';
import { formatContactLabel } from '../services/lineTime';
import { compressImage } from '../services/imageCompression';

interface LineTimeWindowProps {
  onClose: () => void;
  contacts: ChatContact[];
  activeContactId: string | null;
  onSelectContact: (id: string | null) => void;
  activeContact: ChatContact | null;
  messages: ChatMessage[];
  onSendMessage: (recipientId: string, text: string, photoUrl?: string | null) => void;
  currentUserId: string;
}

export const LineTimeWindow: React.FC<LineTimeWindowProps> = ({
  onClose,
  contacts,
  activeContactId,
  onSelectContact,
  activeContact,
  messages,
  onSendMessage,
  currentUserId
}) => {
  const [inputText, setInputText] = useState('');
  const [selectedPhoto, setSelectedPhoto] = useState<string | null>(null);
  const [photoCompressing, setPhotoCompressing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [enlargedPhoto, setEnlargedPhoto] = useState<string | null>(null);
  const [isFullScreen, setIsFullScreen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('lineops.linetime.fullscreen') !== 'false';
    } catch {
      return true;
    }
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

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

  // Обработка загрузки фото
  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setPhotoCompressing(true);
      const compressed = await compressImage(file, 1280, 0.75);
      setSelectedPhoto(compressed);
    } catch (err) {
      console.error('Ошибка сжатия изображения', err);
    } finally {
      setPhotoCompressing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSend = () => {
    if (!activeContactId) return;
    const text = inputText.trim();
    if (!text && !selectedPhoto) return;
    onSendMessage(activeContactId, text, selectedPhoto);
    setInputText('');
    setSelectedPhoto(null);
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

  const onlineCount = contacts.filter(c => c.isOnline && c.id !== 'all').length;

  // Компонент списка контактов
  const ContactsList = (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--surface)]">
      {/* Поиск */}
      <div className="p-3 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 absolute left-2.5 text-neutral-400 pointer-events-none" />
          <input
            type="text"
            className="ui-input w-full pl-8 py-1.5 text-[12.5px]"
            placeholder="Поиск сотрудника, стоянки, борта…"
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

      {/* Список диалогов */}
      <div className="flex-1 min-h-0 overflow-y-auto divide-y" style={{ borderColor: 'var(--border)' }}>
        {filteredContacts.map(c => {
          const label = formatContactLabel(c);
          const lastText = c.lastMessage?.text || (c.lastMessage?.photoUrl ? '📷 Фото дефекта' : 'Нет сообщений');
          const time = c.lastMessage ? new Date(c.lastMessage.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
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
                  <span className="font-semibold text-[13.5px] truncate">{label}</span>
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
    </div>
  );

  // Компонент переписки
  const ChatFeed = (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--surface)]">
      {/* Шапка активного диалога */}
      <div className="p-3 border-b flex items-center justify-between shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
        <div className="flex items-center gap-2.5 min-w-0">
          {!isFullScreen && activeContact && (
            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0 mr-1"
              onClick={() => onSelectContact(null)}
              title="К списку контактов"
              aria-label="Назад к контактам"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="min-w-0">
            <div className="text-[14.5px] font-semibold flex items-center gap-1.5 leading-tight truncate">
              {activeContact ? (
                <>
                  <span className="truncate">{formatContactLabel(activeContact)}</span>
                  {activeContact.isOnline && (
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: 'var(--ok)' }} title="В сети" />
                  )}
                </>
              ) : (
                'Выберите диалог'
              )}
            </div>
            <div className="text-[11.5px] opacity-75 truncate">
              {activeContact ? (
                activeContact.id === 'all'
                  ? 'Общий канал смены (все сотрудники)'
                  : activeContact.isOnline ? 'В сети на перроне' : 'Не в сети'
              ) : (
                'Связь со специалистами ОТО и экипажами'
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Сообщения */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {messages.map(m => {
          const isMine = m.senderId === currentUserId || (currentUserId === 'desk' && (m.senderRole === 'DISPATCHER' || m.senderRole === 'SHIFT_LEAD'));
          const senderLabel = formatContactLabel({
            name: m.senderName,
            role: m.senderRole,
            stand: m.stand,
            tail: m.tail
          });
          const time = new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

          return (
            <div key={m.id} className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
              {!isMine && (
                <span className="text-[11px] font-medium opacity-75 mb-1 px-1 truncate max-w-[85%]">
                  {senderLabel}
                </span>
              )}

              <div
                className="max-w-[85%] rounded-xl px-3.5 py-2 text-[13.5px] shadow-sm flex flex-col gap-1.5"
                style={{
                  background: isMine ? 'var(--accent)' : 'var(--surface-3)',
                  color: isMine ? '#ffffff' : 'var(--text)'
                }}
              >
                {m.photoUrl && (
                  <div className="relative group cursor-pointer overflow-hidden rounded-lg mt-0.5">
                    <img
                      src={m.photoUrl}
                      alt="Фото дефекта"
                      className="max-h-72 w-auto object-cover rounded-lg border border-black/10 hover:opacity-95 transition-opacity"
                      onClick={() => setEnlargedPhoto(m.photoUrl || null)}
                    />
                  </div>
                )}

                {m.text && <p className="leading-snug break-words whitespace-pre-wrap">{m.text}</p>}

                <div className="flex items-center justify-end gap-1 text-[10px] opacity-70 num self-end">
                  <span>{time}</span>
                  {isMine && <Check className="w-3 h-3" />}
                </div>
              </div>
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

      {/* Превью фото перед отправкой */}
      {selectedPhoto && (
        <div className="p-2.5 border-t flex items-center gap-3" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
          <div className="relative">
            <img src={selectedPhoto} alt="Превью" className="w-14 h-14 object-cover rounded border" />
            <button
              type="button"
              className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full p-0.5"
              onClick={() => setSelectedPhoto(null)}
              aria-label="Удалить прикрепленное фото"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <span className="text-[12px] opacity-80">Фото готово к отправке</span>
        </div>
      )}

      {/* Поле ввода */}
      <div className="p-3 border-t shrink-0 flex items-center gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
        <input
          type="file"
          ref={fileInputRef}
          accept="image/*"
          className="hidden"
          onChange={handlePhotoSelect}
        />

        <button
          type="button"
          className="ui-btn ui-btn-icon shrink-0"
          style={{ width: 40, height: 40 }}
          onClick={() => fileInputRef.current?.click()}
          disabled={photoCompressing}
          title="Прикрепить фото дефекта"
          aria-label="Прикрепить фото"
        >
          <Camera className="w-4 h-4" />
        </button>

        <input
          type="text"
          className="ui-input flex-1 text-[13.5px] py-2"
          style={{ height: 40 }}
          placeholder={photoCompressing ? 'Сжатие фото…' : 'Сообщение…'}
          value={inputText}
          onChange={e => setInputText(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={photoCompressing}
        />

        <button
          type="button"
          className="ui-btn ui-btn-primary ui-btn-icon shrink-0"
          style={{ width: 40, height: 40 }}
          onClick={handleSend}
          disabled={(!inputText.trim() && !selectedPhoto) || photoCompressing}
          title="Отправить (Enter)"
          aria-label="Отправить"
        >
          <Send className="w-4 h-4" />
        </button>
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
      {isFullScreen ? (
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
