/**
 * ============================================================================
 * ЗАЯВКА О НЕИСПРАВНОСТИ (`#/report?room=K7Q2`)
 * ----------------------------------------------------------------------------
 * Экран для пилота, бортпроводника или наземной службы: где стоит борт и что
 * случилось, своими словами. Заявка уходит в диспетчерскую. Инженера заявитель
 * не выбирает: вызов создаёт диспетчер, AOG объявляет инженер после осмотра.
 * ============================================================================
 */
import React, { useEffect, useMemo, useState } from 'react';
import { apiUrl } from '../services/serverLink';
import { REQUEST_SOURCE_LABEL, RequestSource } from '../types';

const ERROR_TEXT: Record<string, string> = {
  room_closed: 'Смена с таким кодом не найдена. Уточните код в диспетчерской.',
  too_many_requests: 'Слишком много запросов. Подождите минуту.',
  bad_text: 'Опишите неисправность хотя бы парой слов.',
  bad_tail: 'Бортовой номер: только буквы, цифры и дефис.',
  unknown_stand: 'Выберите стоянку из списка.'
};

interface StatusReply {
  status: 'NEW' | 'ACCEPTED' | 'REJECTED';
  rejectReason?: string;
  call?: { status: string; engineerAssigned: boolean };
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), init);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? 'network');
  return json as T;
}

function statusLine(s: StatusReply | null): string {
  if (!s || s.status === 'NEW') return 'Заявка у диспетчера, ждёт разбора.';
  if (s.status === 'REJECTED') return `Диспетчер отклонил заявку${s.rejectReason ? `: ${s.rejectReason}` : ''}.`;
  if (s.call?.status === 'COMPLETED') return 'Работы по заявке завершены.';
  return s.call?.engineerAssigned ? 'Вызов создан, инженер назначен.' : 'Вызов создан, диспетчерская подбирает инженера.';
}

const ReportApp: React.FC = () => {
  const initialRoom = useMemo(() => new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('room') ?? '', []);
  const [room, setRoom] = useState(initialRoom);
  const [stands, setStands] = useState<{ id: string; label: string }[]>([]);
  const [source, setSource] = useState<RequestSource>('PILOT');
  const [reporter, setReporter] = useState('');
  const [standId, setStandId] = useState('');
  const [tailNumber, setTailNumber] = useState('');
  const [flight, setFlight] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sentId, setSentId] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusReply | null>(null);

  const code = room.trim().toUpperCase();
  useEffect(() => {
    setStands([]);
    if (code.length < 4) return;
    let alive = true;
    api<{ stands: { id: string; label: string }[] }>(`/api/requests/form?room=${encodeURIComponent(code)}`)
      .then(r => { if (alive) { setStands(r.stands); setError(null); } })
      .catch(e => { if (alive) setError(ERROR_TEXT[e.message] ?? 'Нет связи с сервером.'); });
    return () => { alive = false; };
  }, [code]);

  useEffect(() => {
    if (!sentId) return;
    let alive = true;
    const poll = () => api<StatusReply>(`/api/requests/status?room=${encodeURIComponent(code)}&id=${encodeURIComponent(sentId)}`)
      .then(s => { if (alive) setStatus(s); })
      .catch(() => { /* пропала связь: покажем последнее известное, следующий опрос обновит */ });
    void poll();
    const timer = setInterval(poll, 4000);
    return () => { alive = false; clearInterval(timer); };
  }, [sentId, code]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      const r = await api<{ id: string }>('/api/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: code, source, reporter, standId, tailNumber, flight, text })
      });
      setSentId(r.id);
      setStatus(null);
    } catch (err) {
      setError(ERROR_TEXT[(err as Error).message] ?? 'Заявка не отправлена: нет связи с сервером.');
    } finally {
      setSending(false);
    }
  };

  const again = () => { setSentId(null); setStatus(null); setText(''); };

  return (
    <div className="min-h-screen p-4 flex justify-center" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <div className="w-full max-w-md space-y-3">
        <div>
          <h1 className="text-[18px] font-semibold">Заявка о неисправности</h1>
          <div className="text-[13px] mt-1" style={{ color: 'var(--text-3)' }}>
            Заявка уходит в диспетчерскую ОТО. Инженера назначает диспетчер.
          </div>
        </div>
        {sentId ? (
          <div className="ui-card p-3 space-y-3">
            <div className="text-[14px] font-semibold">Заявка передана</div>
            <div className="text-[13px]" aria-live="polite">{statusLine(status)}</div>
            <button className="ui-btn w-full" onClick={again}>Новая заявка</button>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={send}>
            <label className="block">
              <span className="ui-label">Код смены</span>
              <input className="ui-input w-full mt-1" value={room} onChange={e => setRoom(e.target.value)} placeholder="K7Q2" autoCapitalize="characters" required />
            </label>
            <label className="block">
              <span className="ui-label">Кто сообщает</span>
              <select className="ui-input w-full mt-1" value={source} onChange={e => setSource(e.target.value as RequestSource)}>
                {(Object.keys(REQUEST_SOURCE_LABEL) as RequestSource[]).map(s => <option key={s} value={s}>{REQUEST_SOURCE_LABEL[s]}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="ui-label">Фамилия или позывной (необязательно)</span>
              <input className="ui-input w-full mt-1" value={reporter} maxLength={60} onChange={e => setReporter(e.target.value)} />
            </label>
            <label className="block">
              <span className="ui-label">Стоянка</span>
              <select className="ui-input w-full mt-1" value={standId} onChange={e => setStandId(e.target.value)} required disabled={stands.length === 0}>
                <option value="">{stands.length ? 'Выберите стоянку' : 'Сначала введите код смены'}</option>
                {stands.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
            <div className="flex gap-2">
              <label className="block flex-1">
                <span className="ui-label">Борт</span>
                <input className="ui-input w-full mt-1" value={tailNumber} maxLength={12} onChange={e => setTailNumber(e.target.value)} placeholder="RA-73001" />
              </label>
              <label className="block flex-1">
                <span className="ui-label">Рейс</span>
                <input className="ui-input w-full mt-1" value={flight} maxLength={12} onChange={e => setFlight(e.target.value)} placeholder="SU1402" />
              </label>
            </div>
            <label className="block">
              <span className="ui-label">Что случилось</span>
              <textarea className="ui-input w-full mt-1 py-2" style={{ height: 'auto' }} rows={4} maxLength={500} value={text} onChange={e => setText(e.target.value)} placeholder="Своими словами: что заметили, на каком этапе" required />
            </label>
            {error && <div className="text-[13px]" role="alert" style={{ color: 'var(--danger)' }}>{error}</div>}
            <button className="ui-btn ui-btn-primary w-full" disabled={sending || !standId}>{sending ? 'Отправляем…' : 'Отправить в диспетчерскую'}</button>
          </form>
        )}
      </div>
    </div>
  );
};

export default ReportApp;
