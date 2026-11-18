/**
 * ============================================================================
 * АРХИВ СМЕН (SHIFT ARCHIVE MODAL)
 * ----------------------------------------------------------------------------
 * Все закрытые смены сервера: когда шла, чем закончилась, сколько вызовов, AOG
 * и отмен, как укладывались в норматив, сколько минут сэкономил алгоритм. В
 * раскрытой смене — вызовы с причинами отмен и лента всех событий (команды,
 * решения алгоритма, подключения). Смену можно выгрузить целиком (JSON), ленту —
 * в CSV для Excel, а саму смену — продолжить: новая смена начнётся с её
 * итогового состояния. Данные хранит сервер (server/shiftSummary.mjs, архив в базе).
 * ============================================================================
 */
import React, { useCallback, useEffect, useState } from 'react';
import { X, ChevronRight, Download, Play } from 'lucide-react';
import {
  fetchShift, fetchShiftFile, fetchShifts, fetchShiftTimeline, resumeShift,
  type ArchivedShift, type ArchivedTask, type Session, type TimelineRow
} from '../services/serverLink';
import { formatSimClock } from '../utils/time';
import { pluralRu } from '../services/schemeArchive';

interface Props {
  session: Session;
  onClose: () => void;
  /** Смена продолжена: приложение переходит в новую */
  onResumed: (session: Session) => void;
  resumePrevious: boolean;
  onResumePreferenceChange: (on: boolean) => void;
}

const REASON_LABEL: Record<string, string> = {
  closed_by_desk: 'завершена диспетчером',
  idle: 'вкладку закрыли',
  evicted: 'место понадобилось другой смене',
  parked: 'перешли на другой аэропорт',
  shutdown: 'сервер остановлен'
};
const PRIORITY_TAG: Record<string, string> = { AOG: 'ui-tag-danger', URGENT: 'ui-tag-warn', ROUTINE: '' };
const STATUS_LABEL: Record<ArchivedTask['status'], string> = { QUEUED: 'не назначен', DISPATCHED: 'назначен', WORKING: 'в работе', COMPLETED: 'выполнено', CANCELLED: 'отменён' };

const when = (t: number) => new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const dur = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} ч ${min % 60} мин` : `${min} мин`);
const callsWord = (n: number) => `${n} ${pluralRu(n, 'вызов', 'вызова', 'вызовов')}`;

const Kpi: React.FC<{ label: string; value: React.ReactNode; hint?: string }> = ({ label, value, hint }) => (
  <div className="rounded-lg px-2.5 py-2" style={{ background: 'var(--surface-2)' }} title={hint}>
    <div className="ui-label">{label}</div>
    <div className="num text-[17px] font-bold leading-tight mt-0.5">{value}</div>
  </div>
);

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const Detail: React.FC<{ session: Session; shift: ArchivedShift; onResumed: (s: Session) => void; onError: (t: string) => void }> = ({ session, shift, onResumed, onError }) => {
  const [tasks, setTasks] = useState<ArchivedTask[] | null>(null);
  const [resumable, setResumable] = useState(false);
  const [timeline, setTimeline] = useState<TimelineRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const s = shift.summary;

  useEffect(() => {
    let alive = true;
    void fetchShift(session, shift.code).then(d => { if (alive && d) { setTasks(d.tasks); setResumable(d.resumable); } });
    void fetchShiftTimeline(session, shift.code, 200).then(t => { if (alive) setTimeline(t); });
    return () => { alive = false; };
  }, [session, shift.code]);

  const resume = async () => {
    setBusy(true);
    const r = await resumeShift(session, shift.code);
    setBusy(false);
    if (r.ok) onResumed(r.session);
    else onError(r.reason === 'no_free_rooms' ? 'На сервере нет мест для новой смены' : r.reason === 'not_found' ? 'У этой смены нет сохранённого состояния' : 'Сервер не отвечает');
  };
  const download = async (kind: 'export' | 'csv') => {
    const blob = await fetchShiftFile(session, shift.code, kind);
    if (!blob) { onError('Не удалось скачать файл'); return; }
    save(blob, kind === 'export' ? `lineops-shift-${shift.code}.json` : `lineops-shift-${shift.code}.csv`);
  };

  return (
    <div className="px-3 pb-3 pt-1 space-y-3">
      {s && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          <Kpi label="Вызовов" value={s.tasks.total} />
          <Kpi label="AOG" value={s.tasks.aog} />
          <Kpi label="Отменено" value={s.tasks.cancelled} />
          <Kpi label="Не закончены" value={s.tasks.open} hint="Ждали бригаду, ехали или работали к моменту закрытия смены" />
          <Kpi label="В норматив" value={s.sla.pct != null ? `${s.sla.pct}%` : '—'} hint={`Прибыли ${s.sla.arrived}, в срок ${s.sla.within}`} />
          <Kpi label="Прибытие, мин" value={s.sla.avgArrivalMin != null ? s.sla.avgArrivalMin : '—'} hint={s.sla.maxArrivalMin != null ? `Самое долгое ${s.sla.maxArrivalMin} мин` : undefined} />
          <Kpi label="Сэкономлено, мин" value={s.algorithm.decisions > 0 ? s.algorithm.savedMin : '—'} hint="Простой ВС, который алгоритм сэкономил против выбора «на глаз»" />
          <Kpi label="Сотрудников" value={s.crew.total} hint={`B1 ${s.crew.b1}, B2 ${s.crew.b2}, A ${s.crew.a}`} />
        </div>
      )}
      {s && (
        <div className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
          За пультом: {s.people.desks.length ? s.people.desks.join(', ') : 'никого'}; инженеров подключалось {s.people.engineers}. Схема: {s.airfield.mode === 'SVO' ? 'Шереметьево' : 'свой полигон'}, {s.airfield.stands} {pluralRu(s.airfield.stands, 'стоянка', 'стоянки', 'стоянок')} с вызовами.
          {s.topDefects.length > 0 && <> Чаще всего: {s.topDefects.map(d => `${d.name} (${d.count})`).join(', ')}.</>}
        </div>
      )}
      {s?.emergencies && s.emergencies.count > 0 && (
        <div className="rounded-lg px-2.5 py-2 text-[12.5px] leading-relaxed space-y-0.5" style={{ background: 'var(--danger-soft)' }}>
          <div className="ui-label" style={{ color: 'var(--danger)' }}>ЧС за смену · {s.emergencies.count}</div>
          {s.emergencies.list.map((e, i) => (
            <div key={i}>
              <b>{e.label}</b>{e.reason ? ` (${e.reason})` : ''}: {dur(Math.round(e.durationMin))}, в укрытии {e.sheltered} из {e.people}
              {e.allShelteredMin != null ? `, все за ${e.allShelteredMin} мин` : ''}{e.heldCalls ? `, вызовов на паузе ${e.heldCalls}` : ''}{e.cleared ? '' : ', без отбоя к закрытию'}.
            </div>
          ))}
          {s.emergencies.pausedCalls > 0 && <div style={{ color: 'var(--text-2)' }}>Пауза ЧС у {s.emergencies.pausedCalls} {pluralRu(s.emergencies.pausedCalls, 'вызова', 'вызовов', 'вызовов')}, всего {s.emergencies.pausedMin} мин — в норматив не входит.</div>}
        </div>
      )}

      {s?.mcc && s.mcc.reviewed > 0 && (
        <div className="rounded-lg px-2.5 py-2 text-[12.5px] leading-relaxed space-y-0.5" style={{ background: 'var(--surface-2)' }}>
          <div className="ui-label">Решение MCC · {s.mcc.reviewed}</div>
          <div>
            Устранили {s.mcc.rectified}, отложили по MEL {s.mcc.deferred}{s.mcc.aog ? `, AOG ${s.mcc.aog}` : ''}{s.mcc.noFault ? `, не подтвердилось ${s.mcc.noFault}` : ''}.
            {' '}Решал начальник смены: {s.mcc.byLead}{s.mcc.byTimeout ? `; без решения в срок — устранили: ${s.mcc.byTimeout}` : ''}.
          </div>
          {s.mcc.deferredList.map(d => (
            <div key={d.id} style={{ color: 'var(--text-2)' }}>
              <span className="num">{d.id}</span> · {d.stand.replace(/^Стоянка\s*/i, '')}{d.tail ? ` · ${d.tail}` : ''} · {d.fault} · MEL {d.melRef}, кат. {d.mel}, до {new Date(d.dueAt).toLocaleDateString('ru-RU')}
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <button className="ui-btn ui-btn-sm ui-btn-primary" disabled={!resumable || busy} onClick={() => void resume()} title="Новая смена с новым кодом начнётся с итогового состояния этой: вызовы, сотрудники, часы">
          <Play className="w-3.5 h-3.5" /> {busy ? 'Открываю…' : 'Продолжить эту смену'}
        </button>
        <button className="ui-btn ui-btn-sm" onClick={() => void download('export')} title="Итоги, вызовы, события, команды и решения алгоритма одним файлом"><Download className="w-3.5 h-3.5" /> Вся смена (JSON)</button>
        <button className="ui-btn ui-btn-sm" onClick={() => void download('csv')} title="Лента событий для Excel"><Download className="w-3.5 h-3.5" /> Лента (CSV)</button>
      </div>

      <div>
        <div className="ui-label mb-1">Вызовы смены</div>
        {tasks === null ? <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Загрузка…</div> : tasks.length === 0 ? (
          <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>В смене не было вызовов.</div>
        ) : (
          <div className="space-y-1">
            {tasks.map(t => (
              <div key={t.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg px-2.5 py-1.5 text-[12.5px]" style={{ background: 'var(--surface-2)', opacity: t.status === 'CANCELLED' ? 0.75 : 1 }}>
                <span className="num font-semibold">ст. {t.stand}</span>
                <span className="truncate flex-1 min-w-[8rem]">{t.defect}</span>
                {t.priority !== 'ROUTINE' && <span className={`ui-tag ${PRIORITY_TAG[t.priority]}`}>{t.priority}</span>}
                <span className={`ui-tag ${t.status === 'COMPLETED' ? 'ui-tag-ok' : t.status === 'CANCELLED' ? '' : 'ui-tag-warn'}`}>{STATUS_LABEL[t.status]}</span>
                {t.arrivedAtSimSec != null && t.createdAtSimSec != null && (
                  <span className="num" style={{ color: (t.arrivedAtSimSec - t.createdAtSimSec) / 60 <= t.slaLimitMinutes ? 'var(--ok)' : 'var(--danger)' }}>
                    {Math.round(((t.arrivedAtSimSec - t.createdAtSimSec) / 60) * 10) / 10} мин
                  </span>
                )}
                {t.cancelledAtSimSec != null && <span style={{ color: 'var(--text-3)' }}>в {formatSimClock(t.cancelledAtSimSec).slice(0, 5)}{t.cancelReason ? `: ${t.cancelReason}` : ''}</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <div className="ui-label mb-1">Лента событий</div>
        {timeline === null ? <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Загрузка…</div> : timeline.length === 0 ? (
          <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Записей нет.</div>
        ) : (
          <div className="max-h-60 overflow-y-auto rounded-lg" style={{ background: 'var(--surface-2)' }}>
            {timeline.map(r => (
              <div key={`${r.kind}-${r.id}`} className="flex gap-2 px-2.5 py-1 text-[12px] border-b last:border-b-0" style={{ borderColor: 'var(--border)' }}>
                <span className="num shrink-0" style={{ color: 'var(--text-3)' }}>{new Date(r.ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                <span className="min-w-0 flex-1">{r.summary}</span>
                {r.actor && <span className="shrink-0" style={{ color: 'var(--text-3)' }} title={r.deviceName ?? undefined}>{r.actor}{r.device ? <span className="num"> · #{r.device}</span> : null}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export const ShiftArchiveModal: React.FC<Props> = ({ session, onClose, onResumed, resumePrevious, onResumePreferenceChange }) => {
  const [items, setItems] = useState<ArchivedShift[] | null>(null);
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isMountedRef = React.useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => {
      isMountedRef.current = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const load = useCallback(async () => {
    const list = await fetchShifts(session, 50);
    if (isMountedRef.current) setItems(list);
  }, [session]);
  useEffect(() => { void load(); }, [load]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true" aria-label="Архив смен" onClick={onClose}>
      <div className="ui-panel w-full max-w-3xl max-h-[92vh] flex flex-col" onClick={ev => ev.stopPropagation()}>
        <div className="p-4 sm:p-5 flex items-start justify-between gap-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <h3 className="text-[16px] font-bold">Архив смен</h3>
            <p className="text-[13px] mt-0.5" style={{ color: 'var(--text-3)' }}>
              Каждая закрытая смена сохраняется целиком: итоги, вызовы, все события. Хранятся последние 100.
            </p>
          </div>
          <button type="button" className="ui-btn ui-btn-icon shrink-0" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <label className="px-4 sm:px-5 py-2.5 flex items-start gap-2 border-b text-[13px] cursor-pointer" style={{ borderColor: 'var(--border)' }}>
          <input type="checkbox" className="mt-0.5" checked={resumePrevious} onChange={e => onResumePreferenceChange(e.target.checked)} />
          <span>
            При запуске продолжать прошлую смену
            <span className="block text-[12px]" style={{ color: 'var(--text-3)' }}>
              Если её прервали (закрыли вкладку, остановили сервер) и прошло меньше суток. Завершённая кнопкой «Завершить смену» не продолжается: следующая начнётся заново.
            </span>
          </span>
        </label>
        {error && <div className="px-4 sm:px-5 py-2 text-[12.5px]" style={{ color: 'var(--danger)' }} role="alert">{error}</div>}

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {items === null ? (
            <div className="p-6 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>Загрузка архива…</div>
          ) : items.length === 0 ? (
            <div className="p-6 text-center text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
              Архив пока пуст. Смена попадёт сюда, когда закроется: нажатием «Завершить смену» или если диспетчерскую закрыли больше чем на 5 минут.
            </div>
          ) : items.map(sh => {
            const open = openCode === sh.code;
            const s = sh.summary;
            return (
              <div key={sh.code} className="ui-card">
                <button type="button" className="w-full p-3 text-left flex items-center gap-2.5 cursor-pointer" aria-expanded={open} onClick={() => { setOpenCode(open ? null : sh.code); setError(null); }}>
                  <ChevronRight className="w-4 h-4 shrink-0 transition-transform" style={{ color: 'var(--text-3)', transform: open ? 'rotate(90deg)' : undefined }} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="num text-[14px] font-bold">{sh.code}</span>
                      <span className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>{when(sh.createdAt)} – {when(sh.closedAt)}{s ? ` · ${dur(s.durationMin)}` : ''}</span>
                      <span className="ui-tag">{REASON_LABEL[sh.closeReason] ?? sh.closeReason}</span>
                    </div>
                    {s && (
                      <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                        {callsWord(s.tasks.total)}{s.tasks.aog > 0 ? ` · AOG ${s.tasks.aog}` : ''}{s.tasks.cancelled > 0 ? ` · отмен ${s.tasks.cancelled}` : ''}{s.emergencies?.count ? ` · ЧС ${s.emergencies.count}` : ''}{s.sla.pct != null ? ` · в норматив ${s.sla.pct}%` : ''}
                      </div>
                    )}
                  </div>
                </button>
                {open && <Detail session={session} shift={sh} onResumed={r => { onResumed(r); onClose(); }} onError={setError} />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default ShiftArchiveModal;
