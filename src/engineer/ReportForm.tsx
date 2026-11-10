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
  onBack: () => void;
}

/** Кто сообщает — своими словами; для разбора диспетчером из этого выводится источник заявки */
export function sourceFromReporter(text: string): 'PILOT' | 'CABIN_CREW' | 'GROUND_STAFF' | 'OCC' {
  const t = text.toLowerCase();
  if (/пилот|квс|командир|экипаж|штурман|first officer|captain/.test(t)) return 'PILOT';
  if (/бортпровод|стюард|кабин/.test(t)) return 'CABIN_CREW';
  if (/цуп|центр управ|\bocc\b/.test(t)) return 'OCC';
  return 'GROUND_STAFF';
}

const ERRORS: Record<string, string> = {
  room_closed: 'Сейчас нет работающей смены: заявку принять некому.',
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
  s.status === 'NEW' ? 'Замечание у диспетчера (не назначен).'
    : s.status === 'REJECTED' ? `Диспетчер отклонил замечание${s.rejectReason ? `: ${s.rejectReason}` : ''}.`
      : s.call?.status === 'COMPLETED' ? 'Выполнено (оформлен CRS).'
        : s.call?.engineerAssigned ? 'Назначен (специалисты в пути).' : 'Вызов создан (не назначен, подбор бригады).';

export const ReportForm: React.FC<Props> = ({ onBack }) => {
  const [stands, setStands] = useState<{ id: string; label: string }[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [reporter, setReporter] = useState('');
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

  // Стоянки работающей смены: код смены пилоту и наземной службе не нужен, сервер находит смену сам
  useEffect(() => {
    let alive = true;
    void apiFetch('api/requests/form', undefined, { cache: 'no-store' })
      .then(async r => {
        const body = await r.json().catch(() => ({}));
        if (!alive) return;
        setLoaded(true);
        if (!r.ok) { setError(ERRORS[body.error] ?? 'Нет связи с сервером'); return; }
        setError(null);
        setStands(body.stands ?? []);
      })
      .catch(() => { if (alive) { setLoaded(true); setError('Нет связи с сервером'); } });
    return () => { alive = false; };
  }, []);

  // После отправки: что с заявкой — раз в 4 секунды
  useEffect(() => {
    if (!sent) return;
    const id = window.setInterval(() => {
      void apiFetch(`api/requests/status?id=${encodeURIComponent(sent.id)}`, undefined, { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : null))
        .then((s: Status | null) => { if (s) setSent(prev => (prev ? { ...prev, status: statusText(s) } : prev)); })
        .catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(id);
  }, [sent?.id]); // eslint-disable-line react-hooks/exhaustive-deps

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
        body: JSON.stringify({ source: sourceFromReporter(reporter), reporter: reporter.trim(), standId, tailNumber: tail.trim(), text })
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
      <div className="font-semibold text-[15px] text-[var(--text-1)]">Замечания экипажа по прилёту</div>
      <div className="text-[12.5px] text-[var(--text-2)] -mt-1.5 mb-1">Сообщение уйдёт в диспетчерскую ОТО. Назначение специалистов выполняет диспетчер.</div>
      <label className="block">
        <span className="ui-label">Кто сообщает</span>
        <input className="ui-input mt-1" maxLength={60} placeholder="например, КВС рейса SU1402" value={reporter} onChange={e => setReporter(e.target.value)} />
      </label>
      <label className="block">
        <span className="ui-label">Что случилось</span>
        <textarea className="ui-input mt-1" style={{ height: 'auto', padding: '8px 10px' }} rows={4} maxLength={500} readOnly={listening}
          value={listening && partial ? `${text ? `${text} ` : ''}${partial}` : text}
          placeholder="например, стоянка 104, течь масла под левым двигателем"
          onChange={e => setText(e.target.value)} />
      </label>
      {dictation && (
        <button type="button" className={`ui-btn w-full justify-center ${listening ? 'ui-btn-danger' : ''}`} onClick={toggleMic} aria-pressed={listening}>
          {listening ? <><Square size={15} /> Остановить</> : <><Mic size={16} /> Сказать голосом</>}
        </button>
      )}
      <label className="block">
        <span className="ui-label">Стоянка</span>
        <select className="ui-input mt-1" value={standId} onChange={e => setStandId(e.target.value)} required>
          <option value="">{!loaded ? 'Загружаем…' : stands.length ? 'Выберите стоянку' : 'Нет работающей смены'}</option>
          {stands.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </label>
      <label className="block">
        <span className="ui-label">Борт</span>
        <input className="ui-input mt-1 uppercase" maxLength={12} placeholder="если знаете, например RA-73001" value={tail} onChange={e => setTail(e.target.value)} />
      </label>
      {error && <div className="text-[12.5px]" role="alert" style={{ color: 'var(--danger, #e5484d)' }}>{error}</div>}
      <button type="submit" className="ui-btn ui-btn-primary" disabled={busy || listening || !standId || text.trim().length < 3}>
        {busy ? 'Отправляю…' : 'Отправить диспетчеру'}
      </button>
      <button type="button" className="ui-btn" onClick={onBack}><ArrowLeft size={15} /> Назад</button>
    </form>
  );
};
