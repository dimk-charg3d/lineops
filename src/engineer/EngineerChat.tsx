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
  Check,
  Trash2
} from 'lucide-react';
import { ChatAttachmentPayload, ChatContact, ChatMessage } from '../types/chat';
import { formatContactLabel, formatFileSize, readFileAsDataUrl } from '../services/lineTime';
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
  const [selectedVideo, setSelectedVideo] = useState<{ url: string; name: string } | null>(null);
  const [selectedFile, setSelectedFile] = useState<{ url: string; name: string; size: number } | null>(null);
  const [photoCompressing, setPhotoCompressing] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [enlargedPhoto, setEnlargedPhoto] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const voice = useVoiceRecorder();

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
      const url = await readFileAsDataUrl(file);
      setSelectedFile({ url, name: file.name, size: file.size });
    } catch (err) {
      console.error('Ошибка при чтении файла', err);
      setFileError('Не удалось загрузить файл');
    } finally {
      setFileLoading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSend = () => {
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
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: 'var(--ok)' }} />
                  )}
                </>
              ) : (
                'Диспетчерская ОТО'
              )}
            </div>
            <div className="text-[11.5px] opacity-75 truncate">
              {activeContact?.id === 'all'
                ? 'Общий канал смены'
                : activeContact?.id === 'desk'
                ? 'Прямая связь с пультом диспетчера'
                : 'Сообщения смены'}
            </div>
          </div>
        </div>

        {/* Быстрое переключение: Диспетчерская или Общий канал */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={`px-2 py-1 rounded text-[12px] font-medium transition-colors ${activeContactId === 'desk' ? 'bg-white/20' : 'opacity-60'}`}
            onClick={() => onSelectContact('desk')}
          >
            Диспетчер
          </button>
          <button
            type="button"
            className={`px-2 py-1 rounded text-[12px] font-medium transition-colors ${activeContactId === 'all' ? 'bg-white/20' : 'opacity-60'}`}
            onClick={() => onSelectContact('all')}
          >
            <Users className="w-3.5 h-3.5 inline mr-1" />
            Все
          </button>
        </div>
      </div>

      {/* Ошибки загрузки файлов */}
      {fileError && (
        <div className="px-3 py-1.5 text-[12px] text-red-400 bg-red-950/40 border-b border-red-800/40 flex items-center justify-between">
          <span>{fileError}</span>
          <button type="button" onClick={() => setFileError(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Список сообщений */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center text-center opacity-60 text-[13px] px-6">
            Напишите диспетчеру, отправьте фото/видео дефекта или голосовое сообщение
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

                  {m.videoUrl && (
                    <div className="rounded-xl overflow-hidden border border-black/10 mt-0.5 bg-black max-w-[320px]">
                      <video
                        src={m.videoUrl}
                        controls
                        preload="metadata"
                        className="max-h-64 w-full object-contain"
                      />
                    </div>
                  )}

                  {m.fileUrl && (
                    <a
                      href={m.fileUrl}
                      download={m.fileName || 'file'}
                      className="flex items-center gap-2.5 p-2 rounded-xl bg-black/15 hover:bg-black/25 transition-colors border border-white/10 mt-0.5 max-w-[280px] text-inherit no-underline"
                      target="_blank"
                      rel="noopener noreferrer"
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
                    <div className="flex flex-col gap-1.5 mt-0.5">
                      <AudioMessagePlayer src={m.audioUrl} duration={m.audioDuration} />
                      {m.transcription && (
                        <div className="text-[12px] opacity-90 rounded bg-black/20 p-2 flex items-start gap-1.5 leading-snug">
                          <Mic className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-300" />
                          <span className="italic">{m.transcription}</span>
                        </div>
                      )}
                    </div>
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

          {selectedFile && (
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
              type="text"
              className="ui-input flex-1 text-[13.5px]"
              style={{ height: 40 }}
              placeholder={photoCompressing ? 'Сжатие фото…' : fileLoading ? 'Загрузка…' : 'Текст…'}
              value={inputText}
              onChange={e => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={photoCompressing || fileLoading}
            />

            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0 text-amber-400 hover:text-amber-300"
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
