import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Image as ImageIcon, Send, X, ArrowLeft, Users, Search, Check, Circle } from 'lucide-react';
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

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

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

  return (
    <aside
      className="ui-panel absolute right-[396px] top-3 bottom-3 w-[420px] max-w-[calc(100vw-420px)] z-30 flex flex-col overflow-hidden shadow-2xl animate-fade-in"
      style={{
        background: 'var(--surface)',
        borderColor: 'var(--border)',
        boxShadow: '0 8px 32px rgba(0,0,0,0.36)'
      }}
      role="region"
      aria-label="LineTime: мессенджер смены"
    >
      {/* Шапка окна */}
      <div className="p-3 border-b flex items-center justify-between shrink-0" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2 min-w-0">
          {activeContact && (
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
            <div className="text-[14px] font-semibold flex items-center gap-1.5 leading-tight truncate">
              {activeContact ? (
                <>
                  <span className="truncate">{formatContactLabel(activeContact)}</span>
                  {activeContact.isOnline && (
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: 'var(--ok)' }} title="В сети" />
                  )}
                </>
              ) : (
                <>
                  <span>LineTime</span>
                  <span className="text-[11px] font-normal opacity-70">· Смена</span>
                </>
              )}
            </div>
            <div className="text-[11px] opacity-75 truncate">
              {activeContact ? (
                activeContact.id === 'all'
                  ? 'Общий канал смены (все сотрудники)'
                  : activeContact.isOnline ? 'В сети на перроне' : 'Не в сети'
              ) : (
                `В сети: ${onlineCount} чел.`
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            className="ui-btn ui-btn-icon"
            onClick={onClose}
            title="Закрыть мессенджер"
            aria-label="Закрыть мессенджер"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Тело окна: Список контактов или Тред чата */}
      {!activeContact ? (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Поиск */}
          <div className="p-2.5 border-b" style={{ borderColor: 'var(--border)' }}>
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

          {/* Список контактов */}
          <div className="flex-1 min-h-0 overflow-y-auto divide-y" style={{ borderColor: 'var(--border)' }}>
            {filteredContacts.map(c => {
              const label = formatContactLabel(c);
              const lastText = c.lastMessage?.text || (c.lastMessage?.photoUrl ? '📷 Фото дефекта' : 'Нет сообщений');
              const time = c.lastMessage ? new Date(c.lastMessage.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

              return (
                <button
                  key={c.id}
                  type="button"
                  className="w-full p-3 text-left hover:bg-white/5 transition-colors flex items-start gap-3"
                  onClick={() => onSelectContact(c.id)}
                >
                  <div className="relative shrink-0 mt-0.5">
                    <div
                      className="w-9 h-9 rounded-full flex items-center justify-center font-bold text-[12px]"
                      style={{ background: c.id === 'all' ? 'var(--accent)' : 'var(--surface-3)', color: 'var(--text)' }}
                    >
                      {c.id === 'all' ? <Users className="w-4 h-4" /> : label.slice(0, 2).toUpperCase()}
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
                      <span className="font-semibold text-[13px] truncate">{label}</span>
                      {time && <span className="text-[10px] num opacity-60 shrink-0">{time}</span>}
                    </div>

                    <div className="flex items-center justify-between gap-1 mt-1">
                      <p className="text-[11.5px] opacity-70 truncate leading-snug">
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
      ) : (
        /* Тред выбранного диалога */
        <div className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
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
                  {/* Подпись отправителя */}
                  {!isMine && (
                    <span className="text-[10.5px] font-medium opacity-75 mb-1 px-1 truncate max-w-[85%]">
                      {senderLabel}
                    </span>
                  )}

                  <div
                    className="max-w-[85%] rounded-xl px-3 py-2 text-[13px] shadow-sm flex flex-col gap-1.5"
                    style={{
                      background: isMine ? 'var(--accent)' : 'var(--surface-3)',
                      color: isMine ? '#ffffff' : 'var(--text)'
                    }}
                  >
                    {/* Прикрепленное фото */}
                    {m.photoUrl && (
                      <div className="relative group cursor-pointer overflow-hidden rounded-lg mt-0.5">
                        <img
                          src={m.photoUrl}
                          alt="Прикреплённое фото дефекта"
                          className="max-h-56 w-auto object-cover rounded-lg border border-black/10 hover:opacity-95 transition-opacity"
                          onClick={() => setEnlargedPhoto(m.photoUrl || null)}
                        />
                      </div>
                    )}

                    {/* Текст */}
                    {m.text && <p className="leading-snug break-words whitespace-pre-wrap">{m.text}</p>}

                    <div className="flex items-center justify-end gap-1 text-[10px] opacity-70 num self-end">
                      <span>{time}</span>
                      {isMine && <Check className="w-3 h-3" />}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={messagesEndRef} />
          </div>

          {/* Превью прикрепленного фото перед отправкой */}
          {selectedPhoto && (
            <div className="p-2 border-t flex items-center gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
              <div className="relative">
                <img src={selectedPhoto} alt="Превью" className="w-12 h-12 object-cover rounded border" />
                <button
                  type="button"
                  className="absolute -top-1.5 -right-1.5 bg-red-600 text-white rounded-full p-0.5"
                  onClick={() => setSelectedPhoto(null)}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
              <span className="text-[11.5px] opacity-75">Фото готово к отправке</span>
            </div>
          )}

          {/* Строка ввода */}
          <div className="p-2.5 border-t shrink-0 flex items-center gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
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
              onClick={() => fileInputRef.current?.click()}
              disabled={photoCompressing}
              title="Прикрепить фото дефекта"
              aria-label="Прикрепить фото"
            >
              <Camera className="w-4 h-4" />
            </button>

            <input
              type="text"
              className="ui-input flex-1 text-[13px] py-1.5"
              placeholder={photoCompressing ? 'Сжатие фото…' : 'Сообщение…'}
              value={inputText}
              onChange={e => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={photoCompressing}
            />

            <button
              type="button"
              className="ui-btn ui-btn-primary ui-btn-icon shrink-0"
              onClick={handleSend}
              disabled={(!inputText.trim() && !selectedPhoto) || photoCompressing}
              title="Отправить (Enter)"
              aria-label="Отправить"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Лайтбокс для просмотра полноразмерного фото */}
      {enlargedPhoto && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setEnlargedPhoto(null)}
        >
          <div className="relative max-w-3xl max-h-[90vh]">
            <img src={enlargedPhoto} alt="Полный размер" className="max-w-full max-h-[90vh] object-contain rounded-lg" />
            <button
              type="button"
              className="absolute -top-3 -right-3 bg-neutral-800 text-white p-1.5 rounded-full border border-neutral-700"
              onClick={() => setEnlargedPhoto(null)}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
