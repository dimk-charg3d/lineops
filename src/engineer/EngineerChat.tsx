import React, { useEffect, useRef, useState } from 'react';
import { Camera, Send, X, ArrowLeft, Users, Check } from 'lucide-react';
import { ChatContact, ChatMessage } from '../types/chat';
import { formatContactLabel } from '../services/lineTime';
import { compressImage } from '../services/imageCompression';

interface EngineerChatProps {
  onClose: () => void;
  contacts: ChatContact[];
  activeContactId: string | null;
  onSelectContact: (id: string | null) => void;
  activeContact: ChatContact | null;
  messages: ChatMessage[];
  onSendMessage: (recipientId: string, text: string, photoUrl?: string | null) => void;
  currentWorkerId: string;
}

export const EngineerChat: React.FC<EngineerChatProps> = ({
  onClose,
  contacts,
  activeContactId,
  onSelectContact,
  activeContact,
  messages,
  onSendMessage,
  currentWorkerId
}) => {
  const [inputText, setInputText] = useState('');
  const [selectedPhoto, setSelectedPhoto] = useState<string | null>(null);
  const [photoCompressing, setPhotoCompressing] = useState(false);
  const [enlargedPhoto, setEnlargedPhoto] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // При первом открытии, если контакт не выбран, открываем Диспетчерскую по умолчанию
  useEffect(() => {
    if (!activeContactId) {
      onSelectContact('desk');
    }
  }, [activeContactId, onSelectContact]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeContactId]);

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setPhotoCompressing(true);
      const compressed = await compressImage(file, 1280, 0.75);
      setSelectedPhoto(compressed);
    } catch (err) {
      console.error('Ошибка при сжатии фото', err);
    } finally {
      setPhotoCompressing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSend = () => {
    const target = activeContactId || 'desk';
    const text = inputText.trim();
    if (!text && !selectedPhoto) return;
    onSendMessage(target, text, selectedPhoto);
    setInputText('');
    setSelectedPhoto(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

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
              {activeContact ? (
                <>
                  <span className="truncate">{formatContactLabel(activeContact)}</span>
                  {activeContact.isOnline && (
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: 'var(--ok)' }} title="В сети" />
                  )}
                </>
              ) : (
                'Связь со сменой'
              )}
            </div>
            <div className="text-[11px] opacity-75">
              {activeContact?.isOnline ? 'В сети' : 'Офлайн (сообщение сохранится)'}
            </div>
          </div>
        </div>

        {/* Выбор собеседника: Диспетчер / Общий / Коллеги */}
        <div className="flex items-center gap-1">
          <select
            className="ui-input py-1 px-2 text-[11.5px] rounded-md max-w-[140px]"
            value={activeContactId || 'desk'}
            onChange={e => onSelectContact(e.target.value)}
          >
            <option value="desk">Диспетчер ОТО</option>
            <option value="all">Общий эфир</option>
            <optgroup label="Коллеги по смене">
              {contacts.filter(c => c.id !== 'desk' && c.id !== 'all').map(c => (
                <option key={c.id} value={c.id}>
                  {formatContactLabel(c)} {c.isOnline ? '🟢' : ''}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
      </div>

      {/* Список сообщений */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3" style={{ background: 'var(--surface)' }}>
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center opacity-60 p-6">
            <p className="text-[13px]">Нет сообщений в этом диалоге.</p>
            <p className="text-[11.5px] mt-1">Опишите обстановку или прикрепите фото дефекта с перрона.</p>
          </div>
        ) : (
          messages.map(m => {
            const isMine = m.senderId === currentWorkerId;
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
                  <span className="text-[11px] font-medium opacity-75 mb-1 px-1">
                    {senderLabel}
                  </span>
                )}

                <div
                  className="max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[13.5px] shadow-sm flex flex-col gap-1.5"
                  style={{
                    background: isMine ? 'var(--accent)' : 'var(--surface-3)',
                    color: isMine ? '#ffffff' : 'var(--text)'
                  }}
                >
                  {m.photoUrl && (
                    <img
                      src={m.photoUrl}
                      alt="Фото с перрона"
                      className="max-h-64 w-auto object-cover rounded-xl border border-black/10 cursor-pointer"
                      onClick={() => setEnlargedPhoto(m.photoUrl || null)}
                    />
                  )}

                  {m.text && <p className="leading-snug break-words whitespace-pre-wrap">{m.text}</p>}

                  <div className="flex items-center justify-end gap-1 text-[10px] opacity-75 num self-end">
                    <span>{time}</span>
                    {isMine && <Check className="w-3 h-3" />}
                  </div>
                </div>
              </div>
            );
          })
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Превью фото перед отправкой */}
      {selectedPhoto && (
        <div className="p-2 border-t flex items-center gap-3 shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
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
          <span className="text-[12px] opacity-80">Фото готово к отправке диспетчеру</span>
        </div>
      )}

      {/* Панель ввода */}
      <div className="p-3 border-t shrink-0 flex items-center gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
        <input
          type="file"
          ref={fileInputRef}
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={handlePhotoSelect}
        />

        <button
          type="button"
          className="ui-btn ui-btn-icon shrink-0"
          style={{ width: 44, height: 44 }}
          onClick={() => fileInputRef.current?.click()}
          disabled={photoCompressing}
          title="Сделать или прикрепить фото"
          aria-label="Сделать или прикрепить фото"
        >
          <Camera className="w-5 h-5" />
        </button>

        <input
          type="text"
          className="ui-input flex-1 text-[14px]"
          style={{ height: 44 }}
          placeholder={photoCompressing ? 'Сжатие фото…' : 'Текст сообщения…'}
          value={inputText}
          onChange={e => setInputText(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={photoCompressing}
        />

        <button
          type="button"
          className="ui-btn ui-btn-primary ui-btn-icon shrink-0"
          style={{ width: 44, height: 44 }}
          onClick={handleSend}
          disabled={(!inputText.trim() && !selectedPhoto) || photoCompressing}
          title="Отправить"
          aria-label="Отправить"
        >
          <Send className="w-5 h-5" />
        </button>
      </div>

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
