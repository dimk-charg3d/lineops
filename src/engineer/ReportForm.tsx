/**
 * Заявка о неисправности без входа в смену: пилот, бортпроводник, наземная служба, ЦУП.
 * То же, что страница по QR для экипажа (public/report.html), но внутри приложения и с диктовкой:
 * сказанное становится текстом, номер стоянки и борт подхватываются из фразы.
 * Заявка уходит в разбор диспетчерской; вызов создаёт диспетчер, AOG и инженера отсюда не назначить.
 * Запросы идут теми же маршрутами, что и вход (прямой адрес или LineProxy).
 */
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Mic, Square } from 'lucide-react';
import { apiFetch } from '../services/serverLink';
import { canDictate, startDictation } from '../services/dictation';

interface Props {
  /** Код смены, если уже введён на экране входа */
  room: string;
  onBack: () => void;
}

const SOURCES = [
  { id: 'PILOT', label: 'Пилот' },
  { id: 'CABIN_CREW', label: 'Бортпроводник' },
  { id: 'GROUND_STAFF', label: 'Наземная служба' },
  { id: 'OCC', label: 'ЦУП' }
] as const;

const ERRORS: Record<string, string> = {
  room_closed: 'Смена не найдена. Уточните код в диспетчерской.',
  too_many_requests: 'Слишком много запросов. Подождите минуту.',
  bad_text: 'Опишите неисправность хотя бы парой слов.',
  bad_tail: 'Бортовой номер: только буквы, цифры и дефис.',
  unknown_stand: 'Выберите стоянку из списка.'
};

/** Стоянка, названная во фразе: «на сто четвёртой» система уже пишет цифрами — «104» */
export function standFromText(text: string, stands: { id: string; label: string }[]): string | null {
  const norm = (s: string) => s.toUpperCase().replace(/Ё/g, 'Е').replace(/\s+/g, '');
  const words = text.toUpperCase().replace(/Ё/g, 'Е').split(/[^0-9A-ZА-Я]+/).filter(Boolean);
  // «16 А» и «16А» — одна стоянка: склеиваем число с буквой после него
  const tokens = new Set<string>();
  words.forEach((w, i) => { tokens.add(w); if (/^\d+$/.test(w) && /^[A-ZА-Я]$/.test(words[i + 1] ?? '')) tokens.add(w + words[i + 1]); });
  const hit = [...stands].sort((a, b) => b.label.length - a.label.length).find(s => tokens.has(norm(s.label)));
  return hit?.id ?? null;
}

/** Бортовой номер во фразе: «RA-73001», «РА 73001» */
export function tailFromText(text: string): string | null {
  const m = text.match(/(?:^|[^A-Za-zА-Яа-я])(RA|РА)[\s-]?(\d{5})(?!\d)/i);
  return m ? `RA-${m[2]}` : null;
}

type Status = { status: string; rejectReason?: string; call?: { status: string; engineerAssigned: boolean } };
const statusText = (s: Status) =>
  s.status === 'NEW' ? 'Сообщение у диспетчера, ждёт разбора.'
    : s.status === 'REJECTED' ? `Диспетчер отклонил сообщение${s.rejectReason ? `: ${s.rejectReason}` : ''}.`
      : s.call?.status === 'COMPLETED' ? 'Работы завершены.'
        : s.call?.engineerAssigned ? 'Вызов создан, инженер назначен.' : 'Вызов создан, подбираем инженера.';

export const ReportForm: React.FC<Props> = ({ room: initialRoom, onBack }) => {
  const [room, setRoom] = useState(initialRoom);
  const [stands, setStands] = useState<{ id: string; label: string }[]>([]);
  const [source, setSource] = useState<string>(SOURCES[0].id);
  const [standId, setStandId] = useState('');
  const [tail, setTail] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState('');
  const [sent, setSent] = useState<{ id: string; status: string } | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const dictation = canDictate();

  // Стоянки смены: открыто по коду смены, как и страница по QR
  useEffect(() => {
    setStands([]);
    if (room.length !== 4) return;
    let alive = true;
    void apiFetch(`api/requests/form?room=${encodeURIComponent(room)}`, undefined, { cache: 'no-store' })
      .then(async r => {
        const body = await r.json().catch(() => ({}));
        if (!alive) return;
        if (!r.ok) { setError(ERRORS[body.error] ?? 'Нет связи с сервером'); return; }
        setError(null);
        setStands(body.stands ?? []);
      })
      .catch(() => { if (alive) setError('Нет связи с сервером'); });
    return () => { alive = false; };
  }, [room]);

  // После отправки: что с заявкой — раз в 4 секунды
  useEffect(() => {
    if (!sent) return;
    const id = window.setInterval(() => {
      void apiFetch(`api/requests/status?room=${encodeURIComponent(room)}&id=${encodeURIComponent(sent.id)}`, undefined, { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : null))
        .then((s: Status | null) => { if (s) setSent(prev => (prev ? { ...prev, status: statusText(s) } : prev)); })
        .catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(id);
  }, [sent?.id, room]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => stopRef.current?.(), []);

  const applySpoken = (spoken: string) => {
    setText(prev => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken));
    const st = standFromText(spoken, stands);
    if (st) setStandId(st);
    const t = tailFromText(spoken);
    if (t && !tail) setTail(t);
  };

  const toggleMic = () => {
    if (listening) { stopRef.current?.(); return; }
    setError(null);
    setPartial('');
    setListening(true);
    stopRef.current = startDictation({
      onPartial: t => setPartial(t),
      onFinal: t => { setPartial(''); applySpoken(t); },
      onError: m => setError(m),
      onEnd: () => { setListening(false); setPartial(''); stopRef.current = null; }
    });
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch('api/requests', undefined, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ room, source, standId, tailNumber: tail.trim(), text })
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) setError(ERRORS[body.error] ?? 'Нет связи. Текст сохранён, попробуйте ещё раз.');
      else setSent({ id: body.id, status: statusText({ status: 'NEW' }) });
    } catch {
      setError('Нет связи. Текст сохранён, попробуйте ещё раз.');
    }
    setBusy(false);
  };

  if (sent) {
    return (
      <div className="px-4 py-5 flex flex-col gap-3">
        <div className="ui-label">Заявка отправлена</div>
        <div className="text-[14px]" aria-live="polite">{sent.status}</div>
        <button type="button" className="ui-btn ui-btn-primary" onClick={() => { setSent(null); setText(''); setTail(''); }}>Новое сообщение</button>
        <button type="button" className="ui-btn" onClick={onBack}><ArrowLeft size={15} /> К входу в смену</button>
      </div>
    );
  }

  return (
    <form onSubmit={send} className="px-4 py-5 flex flex-col gap-3">
      <label className="block">
        <span className="ui-label">Код смены</span>
        <input className="ui-input mt-1 num uppercase" maxLength={4} placeholder="K7Q2" value={room} onChange={e => setRoom(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
      </label>
      <div className="ui-seg w-full" role="radiogroup" aria-label="Кто сообщает">
        {SOURCES.map(s => (
          <button key={s.id} type="button" className="flex-1 text-[12.5px]" data-active={source === s.id} role="radio" aria-checked={source === s.id} onClick={() => setSource(s.id)}>{s.label}</button>
        ))}
      </div>
      <div className="block">
        <span className="ui-label">Что случилось</span>
        <div className="relative mt-1">
          <textarea className="ui-input" rows={4} maxLength={500} value={listening && partial ? `${text ? `${text} ` : ''}${partial}` : text} readOnly={listening}
            placeholder={dictation ? 'Нажмите микрофон и скажите: «Стоянка 104, течь масла под левым двигателем»' : 'Своими словами'}
            onChange={e => setText(e.target.value)} style={{ paddingRight: dictation ? 56 : undefined }} />
          {dictation && (
            <button type="button" onClick={toggleMic} aria-label={listening ? 'Остановить диктовку' : 'Сказать голосом'}
              className="absolute right-2 top-2 w-11 h-11 rounded-full flex items-center justify-center text-white"
              style={{ background: listening ? 'var(--danger, #e5484d)' : 'var(--accent, #2f6fed)' }}>
              {listening ? <Square size={18} /> : <Mic size={20} />}
            </button>
          )}
        </div>
        {listening && <div className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>Слушаю…</div>}
      </div>
      <label className="block">
        <span className="ui-label">Стоянка</span>
        <select className="ui-input mt-1" value={standId} onChange={e => setStandId(e.target.value)} required>
          <option value="">{room.length !== 4 ? 'Сначала введите код смены' : stands.length ? 'Выберите стоянку' : 'Загружаем…'}</option>
          {stands.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </label>
      <label className="block">
        <span className="ui-label">Борт (если знаете)</span>
        <input className="ui-input mt-1 uppercase" maxLength={12} placeholder="RA-73001" value={tail} onChange={e => setTail(e.target.value)} />
      </label>
      {error && <div className="text-[12.5px]" role="alert" style={{ color: 'var(--danger, #e5484d)' }}>{error}</div>}
      <button type="submit" className="ui-btn ui-btn-primary" disabled={busy || listening || room.length !== 4 || !standId || text.trim().length < 3}>
        {busy ? 'Отправляю…' : 'Отправить диспетчеру'}
      </button>
      <button type="button" className="ui-btn" onClick={onBack}><ArrowLeft size={15} /> К входу в смену</button>
    </form>
  );
};
