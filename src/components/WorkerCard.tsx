/**
 * ============================================================================
 * КАРТОЧКА СОТРУДНИКА (WORKER CARD)
 * ----------------------------------------------------------------------------
 * Открывается кликом по сотруднику на карте или в списке смены:
 *   - кто это, где и чем занят, допуски на типы ВС;
 *   - текущий маршрут, если он на вызове: схема пути от его точки и этапы
 *     «вызов → выезд → прибытие → работы» со временем по часам смены;
 *   - QR-код корпоративного бота в Telegram: сотрудник сканирует его
 *     телефоном и сразу входит под своим ID, без пароля (тестовый стенд);
 *   - правка квалификации, базы и закреплённой машины.
 * Перемещение — перетаскиванием маркера на карте, а не вводом координат.
 * ============================================================================
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Worker, CategoryCode, ThemeMode, Stand, Facility, OtoTask, CrewNotification } from '../types';
import { SVO_FACILITIES } from '../constants';
import { X, Smartphone, Copy, Check, ChevronDown, Phone, ZoomIn } from 'lucide-react';
import { CATEGORY_NAME, VEHICLE_LABEL, workerStatusOf } from '../utils/workerStatus';
import { phoneFor, telHref } from '../utils/contact';
import { DEFAULT_POSITION, POSITION_SUGGESTIONS, shortName } from '../engine/roster';
import { externalWorkerId } from '../utils/telegram';
import { formatSimClock } from '../utils/time';
import { AIRCRAFT_GROUP_LABEL, AIRCRAFT_TYPES_BY_GROUP, AircraftGroup, AircraftRating, licenseMark, aircraftGroupOf, SIM_TODAY, AUTHORIZATION_LABEL, AUTHORIZATION_SHORT } from '../core/qualification';
import { getRegulation } from '../services/regulation';
import { RoutePreview, remainingRoute } from './EngineerFeed';
import { QrCode } from './QrCode';

interface WorkerCardProps {
  worker: Worker | null;
  isOpen: boolean;
  onClose: () => void;
  onSaveWorker: (workerId: string, updates: Partial<Worker>) => void;
  theme: ThemeMode;
  stands?: Stand[];
  facilities?: Facility[];
  tasks?: OtoTask[];
  notifications?: CrewNotification[];
  simClockSec?: number;
  onOpenPhone?: (workerId: string) => void;
  /** Код смены на сервере: ID и QR действуют только в ней; null — смена в этой вкладке, бота нет */
  shiftRoom?: string | null;
  /** PIN смены для входа инженера: передаётся в QR для автовхода */
  shiftPin?: string | null;
}

const CATEGORY: { code: CategoryCode; name: string; category: Worker['category'] }[] = [
  { code: 'B1', name: 'Планер и двигатели', category: 'ENGINES_AIRFRAME' },
  { code: 'B2', name: 'Авионика', category: 'AVIONICS' },
  { code: 'A', name: 'Линейный техник', category: 'GENERAL_MECHANIC' }
];

const fmtDate = (iso?: string) => (iso || '').split('-').reverse().join('.') || '—';

const GROUPS = Object.keys(AIRCRAFT_TYPES_BY_GROUP) as AircraftGroup[];
type RatingDraft = Record<AircraftGroup, { on: boolean; until: string }>;
/** Допуски сотрудника по группам ВС: группа отмечена, если допуск есть хотя бы на один её тип; срок — самый поздний */
function ratingDraftOf(ratings: AircraftRating[] | undefined): RatingDraft {
  const out = {} as RatingDraft;
  for (const g of GROUPS) {
    const dates = (ratings ?? []).filter(r => (r.aircraftTypes || []).some(t => AIRCRAFT_TYPES_BY_GROUP[g]?.includes(t))).map(r => r.validUntil).sort();
    out[g] = { on: dates.length > 0, until: dates.at(-1) ?? '2027-10-12' };
  }
  return out;
}
const ratingsFromDraft = (d: RatingDraft): AircraftRating[] =>
  GROUPS.filter(g => d[g].on).map(g => ({ aircraftTypes: AIRCRAFT_TYPES_BY_GROUP[g], validUntil: d[g].until }));
const initials = (name: string) => (name || '').trim().split(/\s+/).slice(0, 2).map(p => p[0] || '').join('').toUpperCase() || 'ИН';

/** Этап маршрута на полосе времени */
interface Stage { label: string; at: number | null; done: boolean }

/**
 * Этапы текущего вызова сотрудника по часам смены: когда вызвали, когда выехал,
 * когда будет (или был) у борта и когда закончит работы. null — вызова нет.
 */
export function routeStages(worker: Pick<Worker, 'id' | 'status'>, task: OtoTask | undefined, note: CrewNotification | undefined, now: number) {
  if (!task || !note) return null;
  const created = task.createdAtSimSec ?? note.sentAtSimSec;
  const depart = note.status === 'ACCEPTED' ? note.respondedAtSimSec ?? null : null;
  const arrive = depart != null ? depart + note.etaMinutes * 60 : null;
  const onSite = worker.status === 'WORKING_ON_SITE';
  const workLeft = Math.max(0, (task.targetWorkSec || 0) - (task.elapsedWorkSec || 0));
  const finish = onSite ? now + workLeft : arrive != null ? arrive + (task.targetWorkSec || 0) : null;
  const deadline = created + 15 * 60;
  const stages: Stage[] = [
    { label: 'Вызов', at: created, done: true },
    { label: 'Выезд', at: depart, done: depart != null },
    { label: 'У борта', at: arrive, done: onSite },
    { label: 'Готово', at: finish, done: false }
  ];
  // Доля пройденного пути: по физическому расчету (если есть transitProgressPct) либо по времени от выезда до прибытия
  const physicalTransit = (task.transitProgressPct != null && task.transitProgressPct > 0)
    ? task.transitProgressPct / 100
    : null;
  const transit = physicalTransit ?? (depart != null && arrive != null && arrive > depart ? Math.max(0, Math.min(1, (now - depart) / (arrive - depart))) : 0);
  const progress = onSite ? 2 + Math.min(1, (task.elapsedWorkSec || 0) / Math.max(1, task.targetWorkSec || 1)) : depart != null ? 1 + transit : 0;
  return { stages, progress, deadline, late: arrive != null && arrive > deadline };
}

/** Статус словами: дежурный у стоянки и перетащенный, идущий домой, — отдельно от «на базе» */
function statusLabel(w: Worker, fallback: string, stands?: Stand[]): string {
  const duty = w.dutyStandId ? stands?.find(s => s.id === w.dutyStandId) : undefined;
  if (w.status === 'FREE_PATROLLING' && w.homingToBase) return duty ? `Свободен, идёт на пост у ${duty.label}` : 'Свободен, идёт на базу';
  if (w.status === 'FREE_STATIONARY' && duty) return `Свободен, дежурит у стоянки ${duty.label}`;
  return fallback;
}

export const WorkerCard: React.FC<WorkerCardProps> = ({
  worker,
  isOpen,
  onClose,
  onSaveWorker,
  stands,
  facilities,
  tasks = [],
  notifications = [],
  simClockSec = 0,
  onOpenPhone,
  shiftRoom = null,
  shiftPin = null
}) => {
  const availableFacilities = useMemo(() => (facilities && facilities.length > 0 ? facilities : SVO_FACILITIES), [facilities]);

  const [categoryCode, setCategoryCode] = useState<CategoryCode>('B1');
  const [fullName, setFullName] = useState('');
  const [position, setPosition] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [baseId, setBaseId] = useState('');
  const [hasVehicle, setHasVehicle] = useState(false);
  const [ratingDraft, setRatingDraft] = useState<RatingDraft>(() => ratingDraftOf(undefined));
  const [walkInput, setWalkInput] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [qrZoomed, setQrZoomed] = useState(false);

  const workerId = worker?.id;
  useEffect(() => {
    if (!worker) return;
    setCategoryCode(worker.categoryCode);
    setFullName(worker.fullName ?? worker.name);
    setPosition(worker.position ?? DEFAULT_POSITION[worker.categoryCode]);
    setPhoneInput(worker.phone ?? '');
    setBaseId(worker.baseId);
    setHasVehicle(worker.vehicle === 'APRON_VEHICLE');
    setRatingDraft(ratingDraftOf(worker.ratings));
    setWalkInput(worker.walkKmH ? String(worker.walkKmH) : '');
    setEditOpen(false);
    setCopied(false);
    setQrZoomed(false);
    // Форма заполняется при открытии карточки, а не на каждый тик симуляции
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workerId, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (qrZoomed) setQrZoomed(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, qrZoomed, onClose]);

  const appUrl = useMemo(() => {
    if (!worker) return '';
    const base = typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}#/engineer`
      : 'https://charg3d.ru/lineops/#/engineer';
    const cleanId = worker.id.replace(/^w-/i, '').toUpperCase();
    const params = new URLSearchParams();
    if (shiftRoom) params.set('room', shiftRoom);
    if (shiftPin) params.set('pin', shiftPin);
    params.set('w', cleanId);
    return `${base}?${params.toString()}`;
  }, [worker?.id, shiftRoom, shiftPin]);

  if (!isOpen || !worker) return null;

  const isBusy = worker.status !== 'FREE_STATIONARY' && worker.status !== 'FREE_PATROLLING';
  const st = workerStatusOf(worker);
  const base = availableFacilities.find(f => f.id === worker.baseId);
  const task = worker.currentTaskId ? tasks.find(t => t.id === worker.currentTaskId) : undefined;
  const note = task ? notifications.find(n => n.taskId === task.id && n.workerId === worker.id && (n.status === 'ACCEPTED' || n.status === 'SENT')) : undefined;
  const route = routeStages(worker, task, note, simClockSec);
  const liveRoute = worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE' ? remainingRoute(worker) : null;
  const waypoints = liveRoute ?? note?.waypoints ?? null;
  const shiftId = shiftRoom ? externalWorkerId(shiftRoom, worker.id) : null;
  const phone = worker.phone || phoneFor(worker.id);
  const standOf = (label?: string) => (label || '').replace(/^Стоянка\s*/i, '');

  const ratingsChanged = GROUPS.some(g => {
    const was = ratingDraftOf(worker.ratings)[g], now = ratingDraft[g];
    return was.on !== now.on || (now.on && was.until !== now.until);
  });
  // Пустой список значит «ограничений нет», поэтому снять все допуски разом нельзя
  const ratingsValid = !ratingsChanged || GROUPS.some(g => ratingDraft[g].on);
  const walkNumber = Number(walkInput.replace(',', '.'));
  const walkValid = walkInput.trim() === '' || (walkNumber >= 2 && walkNumber <= 8);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    // «Иванов Иван Иванович» → на карте «Иванов И. И.»; одно слово остаётся как есть
    const parts = fullName.replace(/\s+/g, ' ').trim().split(' ');
    const updates: Partial<Worker> = {
      ...(parts[0] ? { fullName: parts.join(' '), name: parts.length > 1 ? shortName(parts[0], parts[1], parts[2]) : parts[0] } : {}),
      position: position.trim() || DEFAULT_POSITION[categoryCode],
      phone: phoneInput.trim(),
      categoryCode,
      category: CATEGORY.find(c => c.code === categoryCode)!.category,
      baseId
    };
    // Машина из общего пула остается за сотрудником до возврата на автопарк
    if (!isBusy && !worker.borrowedVehicleFrom) updates.vehicle = hasVehicle ? 'APRON_VEHICLE' : 'WALK';
    // Допуски пишутся, только если их меняли: иначе точечный набор заменился бы группами
    if (ratingsChanged) updates.ratings = ratingsFromDraft(ratingDraft);
    updates.walkKmH = walkValid ? Number(walkInput.replace(',', '.')) || 0 : worker.walkKmH ?? 0;
    onSaveWorker(worker.id, updates);
    onClose();
  };

  const copyId = () => {
    navigator.clipboard?.writeText(shiftId ?? worker.id).then(() => setCopied(true), () => {});
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ui-panel w-full max-w-[560px] max-h-[92vh] overflow-y-auto p-5 space-y-4">
        {/* Кто это */}
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-full flex items-center justify-center text-[14px] font-bold text-white shrink-0" style={{ background: 'var(--accent)' }}>
            {initials(worker.name)}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-[17px] font-bold truncate" title={worker.id}>{worker.fullName ?? worker.name}</h3>
            <div className="text-[12.5px] truncate" style={{ color: 'var(--text-3)' }}>{worker.position ?? DEFAULT_POSITION[worker.categoryCode]}</div>
            <div className="text-[13px] mt-0.5 flex items-center gap-1.5 flex-wrap" style={{ color: 'var(--text-2)' }}>
              <span className="inline-block w-2 h-2 rounded-full" style={{ background: st.color }} />
              <span>{statusLabel(worker, st.label, stands)}</span>
              <span style={{ color: 'var(--text-3)' }}>· {CATEGORY_NAME[worker.categoryCode]}</span>
            </div>
          </div>
          <div className="flex gap-2 shrink-0">
            {onOpenPhone && (
              <button type="button" className="ui-btn ui-btn-icon" onClick={() => { onOpenPhone(worker.id); onClose(); }} title="Телефон сотрудника на экране" aria-label="Телефон сотрудника">
                <Smartphone className="w-4 h-4" />
              </button>
            )}
            <button type="button" className="ui-btn ui-btn-icon" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
          </div>
        </div>

        {/* Квалификационный формуляр ФАП-147 / ФАП-285 */}
        <div className="ui-card p-3 space-y-1.5 border" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
          <div className="flex items-center justify-between">
            <span className="ui-label text-[11px] font-semibold tracking-wider uppercase" style={{ color: 'var(--accent)' }}>
              Свидетельство специалиста по ТО (ФАП-147)
            </span>
            <span className="font-mono font-bold text-[12px] px-2 py-0.5 rounded tracking-wide text-white" style={{ background: 'var(--accent)' }}>
              Отметка {licenseMark(worker.categoryCode)}{worker.ratings?.some(r => (r.aircraftTypes || []).some(t => aircraftGroupOf(t) === 'HELICOPTER')) ? ` / ${licenseMark(worker.categoryCode, 'Ми-8АМТ')}` : ''}
            </span>
          </div>
          <div className="text-[12px] space-y-0.5">
            <div className="flex items-baseline gap-1.5">
              <span style={{ color: 'var(--text-3)' }}>Type Rating:</span>
              <span className="font-medium text-[var(--text)]">
                {worker.ratings && worker.ratings.length > 0
                  ? worker.ratings.flatMap(r => r.aircraftTypes || []).join(', ')
                  : 'Все типы парка SVO'}
              </span>
            </div>
            {worker.ratings && worker.ratings.length > 0 && (
              <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-3)' }}>
                <span>Срок действия отметки:</span>
                <span className="font-mono font-semibold" style={{ color: worker.ratings.some(r => r.validUntil < SIM_TODAY) ? 'var(--danger)' : 'var(--ok)' }}>
                  до {fmtDate(worker.ratings[0]?.validUntil || '2027-06-30')}
                </span>
              </div>
            )}
            {worker.authorizations && worker.authorizations.length > 0 && (
              <div className="pt-1.5 mt-1 border-t flex items-center gap-1.5 flex-wrap" style={{ borderColor: 'var(--border)' }}>
                <span className="text-[11px] font-semibold" style={{ color: 'var(--text-3)' }}>Допуски организации (ФАП-285):</span>
                {worker.authorizations.map(a => (
                  <span key={a} className="font-mono px-1.5 py-0.5 rounded text-[10.5px] font-medium" style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }} title={AUTHORIZATION_LABEL[a]}>
                    {AUTHORIZATION_SHORT[a]}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
          <div className="ui-card px-2.5 py-2">
            <dt className="truncate whitespace-nowrap" style={{ color: 'var(--text-3)' }}>{shiftId ? 'ID в смене' : 'Табельный'}</dt>
            <dd className="num font-semibold flex items-center gap-1">
              <span className="truncate">{shiftId ?? worker.id}</span>
              <button type="button" onClick={copyId} title="Скопировать" aria-label="Скопировать ID" style={{ color: 'var(--text-3)' }}>
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </dd>
          </div>
          <div className="ui-card px-2.5 py-2">
            <dt className="truncate whitespace-nowrap" style={{ color: 'var(--text-3)' }}>База</dt>
            <dd className="font-semibold truncate" title={base?.name}>{base?.name || worker.baseId}</dd>
          </div>
          <div className="ui-card px-2.5 py-2">
            <dt className="truncate whitespace-nowrap" style={{ color: 'var(--text-3)' }}>Транспорт</dt>
            <dd className="font-semibold truncate">{VEHICLE_LABEL[worker.vehicle]}</dd>
          </div>
          {worker.gps && (
            <div className="ui-card px-2.5 py-2">
              <dt className="truncate whitespace-nowrap" style={{ color: 'var(--text-3)' }}>Геопозиция</dt>
              <dd className="font-semibold truncate" style={{ color: worker.gps.live ? 'var(--ok)' : 'var(--danger)' }}>
                {worker.gps.live ? `${worker.gps.relative ? 'Условная' : 'GPS'} · ±${Math.round(worker.gps.accuracyM)} м` : 'Сигнал потерян'}
              </dd>
            </div>
          )}
          <div className="ui-card px-2.5 py-2">
            <dt className="truncate whitespace-nowrap" style={{ color: 'var(--text-3)' }} title="Вызовов за смену">Вызовы</dt>
            <dd className="num font-semibold truncate">{worker.dispatchedCount || 0}</dd>
          </div>
        </dl>

        {/* Текущий маршрут */}
        {task && route && (
          <section>
            <div className="ui-label mb-1.5">Текущий маршрут</div>
            <div className="ui-card p-3 space-y-2.5">
              <div className="flex items-baseline gap-2">
                <span className="num text-[20px] font-bold leading-none">{standOf(task.standLabel)}</span>
                <span className="text-[13px] truncate" style={{ color: 'var(--text-2)' }}>{task.defectLabel || task.categoryLabel}</span>
                {task.priority === 'AOG' && <span className="ui-tag ui-tag-danger ml-auto">AOG</span>}
              </div>
              {waypoints && waypoints.length > 1 && (
                <RoutePreview waypoints={waypoints} position={worker.status !== 'WORKING_ON_SITE' ? { x: worker.x, y: worker.y } : undefined} />
              )}
              <StageBar stages={route.stages} progress={route.progress} />
              <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--text-3)' }}>
                <span>{note ? `${Math.round(note.distanceMeters)} м · ${note.vehicleLabel}` : ''}</span>
                <span>
                  норматив до <span className="num font-semibold" style={{ color: route.late ? 'var(--danger)' : 'var(--text)' }}>{formatSimClock(route.deadline)}</span>
                </span>
              </div>
            </div>
          </section>
        )}

        {/* Фирменное приложение LineOps */}
        <section className="ui-card p-3 flex gap-3.5 items-center">
          <button
            type="button"
            onClick={() => setQrZoomed(true)}
            className="relative group cursor-zoom-in shrink-0 rounded-lg p-1 bg-white hover:ring-2 hover:ring-[var(--accent)] transition-all focus:outline-none"
            title="Нажмите, чтобы увеличить QR-код"
            aria-label="Увеличить QR-код для входа"
          >
            <QrCode value={appUrl} size={132} title={`Вход в приложение: ${worker.name}`} />
            <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity rounded-lg flex items-center justify-center text-white">
              <ZoomIn className="w-6 h-6 drop-shadow" />
            </div>
          </button>
          <div className="min-w-0 space-y-1.5 flex-1">
            <div className="text-[14px] font-semibold flex items-center gap-1.5">
              <Smartphone className="w-4 h-4" style={{ color: 'var(--accent-text)' }} />
              Приложение инженера LineOps
            </div>
            <div className="text-[12.5px] leading-snug" style={{ color: 'var(--text-2)' }}>
              Наведите камеру телефона для входа в фирменное приложение инженера LineOps. Вызовы, маршрут по перрону и оповещения сразу придут на устройство.
            </div>
            <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
              ID сотрудника: <span className="num font-semibold" style={{ color: 'var(--text)' }}>{shiftId ?? worker.id}</span>{shiftRoom ? <> · смена <span className="num font-semibold">{shiftRoom}</span></> : ''}{shiftPin ? <> · PIN <span className="num font-semibold">{shiftPin}</span></> : ''}
            </div>
            <div className="flex gap-2 pt-0.5">
              <a className="ui-btn ui-btn-sm ui-btn-primary flex items-center gap-1.5" href={appUrl} target="_blank" rel="noreferrer">
                <Smartphone className="w-3.5 h-3.5" /> Открыть приложение
              </a>
              <a className="ui-btn ui-btn-sm num flex items-center gap-1.5" href={telHref(phone)} title={worker.phone ? 'Рабочий телефон' : 'Служебный номер (демонстрация)'}>
                <Phone className="w-3.5 h-3.5" />{phone}
              </a>
            </div>
          </div>
        </section>

        {/* Выход на смену и пауза движения */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-[13px]">
            <span className="flex-1" style={{ color: worker.offShift ? 'var(--warn)' : 'var(--text-2)' }}>{worker.offShift ? 'Не на смене: вызовы не получает' : 'На смене'}</span>
            <button type="button" className="ui-btn ui-btn-sm" disabled={!worker.offShift && !!worker.currentTaskId} title={!worker.offShift && worker.currentTaskId ? 'Сотрудник на вызове' : undefined} onClick={() => onSaveWorker(worker.id, { offShift: !worker.offShift })}>
              {worker.offShift ? 'Вернуть на смену' : 'Снять со смены'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 text-[13px] ui-card px-3 py-2" style={{ background: 'var(--surface-2)' }}>
            <div className="flex items-center gap-2 min-w-0">
              <span className={`w-2 h-2 rounded-full shrink-0 ${worker.movementPaused ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'}`} />
              <span className="truncate" style={{ color: worker.movementPaused ? 'var(--warn)' : 'var(--text-2)' }}>
                {worker.movementPaused ? 'Движение на паузе' : 'Движение активно'}
              </span>
            </div>
            <button
              type="button"
              className={`ui-btn ui-btn-sm shrink-0 ${worker.movementPaused ? 'ui-btn-primary' : ''}`}
              onClick={() => onSaveWorker(worker.id, { movementPaused: !worker.movementPaused })}
              title="Остановить или возобновить движение агента без сброса маршрута (п. 3.1 ТЗ)"
            >
              {worker.movementPaused ? 'Возобновить' : 'Пауза'}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 text-[13px] ui-card px-3 py-2" style={{ background: 'var(--surface-2)' }}>
            <div className="flex items-center gap-2 min-w-0">
              <span className={`w-2 h-2 rounded-full shrink-0 ${worker.vehicle === 'APRON_VEHICLE' ? 'bg-sky-400' : 'bg-slate-400'}`} />
              <span className="truncate" style={{ color: 'var(--text-2)' }}>
                {worker.vehicle === 'APRON_VEHICLE' ? 'Спецтранспорт' : 'Пеший ход'}
              </span>
            </div>
            <button
              type="button"
              className={`ui-btn ui-btn-sm shrink-0 ${worker.vehicle === 'APRON_VEHICLE' ? 'ui-btn-primary' : ''}`}
              disabled={isBusy || !!worker.borrowedVehicleFrom}
              onClick={() => onSaveWorker(worker.id, { vehicle: worker.vehicle === 'APRON_VEHICLE' ? 'WALK' : 'APRON_VEHICLE' })}
              title={isBusy ? 'Сотрудник на вызове' : 'Принудительно включить/отключить спецтранспорт инженеру (п. 3.3 ТЗ)'}
            >
              {worker.vehicle === 'APRON_VEHICLE' ? `На авто (${getRegulation().vehicleKmH} км/ч)` : `Пешком (${getRegulation().walkKmH} км/ч)`}
            </button>
          </div>
        </div>

        {/* Правка */}
        <div>
          <button type="button" className="ui-label flex items-center gap-1 cursor-pointer" onClick={() => setEditOpen(v => !v)} aria-expanded={editOpen}>
            Изменить квалификацию, допуски и базу <ChevronDown className="w-3.5 h-3.5" style={{ transform: editOpen ? 'rotate(180deg)' : undefined }} />
          </button>
          {editOpen && (
            <form className="mt-2.5 space-y-3" onSubmit={handleSave}>
              <label className="block">
                <span className="ui-label">ФИО полностью</span>
                <input className="ui-input mt-1.5" value={fullName} onChange={e => setFullName(e.target.value)} placeholder="Иванов Иван Иванович" maxLength={120} />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="ui-label">Должность</span>
                  <input className="ui-input mt-1.5" value={position} onChange={e => setPosition(e.target.value)} list="lineops-card-positions" maxLength={60} />
                  <datalist id="lineops-card-positions">
                    {POSITION_SUGGESTIONS[categoryCode].map(p => <option key={p} value={p} />)}
                  </datalist>
                </label>
                <label className="block">
                  <span className="ui-label">Телефон</span>
                  <input className="ui-input mt-1.5 num" value={phoneInput} onChange={e => setPhoneInput(e.target.value)} inputMode="tel" placeholder={phoneFor(worker.id)} maxLength={20} />
                </label>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {CATEGORY.map(c => (
                  <button
                    type="button"
                    key={c.code}
                    onClick={() => setCategoryCode(c.code)}
                    className="ui-card p-2.5 text-left cursor-pointer"
                    style={categoryCode === c.code ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : undefined}
                    aria-pressed={categoryCode === c.code}
                  >
                    <div className="text-[13px] font-semibold">{c.name}</div>
                    <div className="num text-[11px]" style={{ color: 'var(--text-3)' }}>{licenseMark(c.code)}</div>
                  </button>
                ))}
              </div>
              <div>
                <span className="ui-label">Допуски на типы ВС</span>
                <div className="mt-1.5 space-y-1.5">
                  {GROUPS.map(g => (
                    <div key={g} className="flex items-center gap-2 text-[13px]">
                      <label className="flex-1 flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={ratingDraft[g].on} onChange={e => setRatingDraft(d => ({ ...d, [g]: { ...d[g], on: e.target.checked } }))} />
                        <span>{AIRCRAFT_GROUP_LABEL[g]}</span>
                      </label>
                      <input type="date" className="ui-input" style={{ width: 150 }} aria-label={`Допуск до: ${AIRCRAFT_GROUP_LABEL[g]}`} disabled={!ratingDraft[g].on} value={ratingDraft[g].until} onChange={e => setRatingDraft(d => ({ ...d, [g]: { ...d[g], until: e.target.value || d[g].until } }))} />
                    </div>
                  ))}
                </div>
                {!ratingsValid && <div className="text-[12px] mt-1" style={{ color: 'var(--danger)' }}>Нужен хотя бы один допуск.</div>}
              </div>
              <label className="block">
                <span className="ui-label">Своя скорость пешком, км/ч</span>
                <input className="ui-input mt-1.5" inputMode="decimal" value={walkInput} onChange={e => setWalkInput(e.target.value)} placeholder={`как в регламенте: ${getRegulation().walkKmH}`} aria-label="Своя скорость пешком" />
                {!walkValid && <span className="block text-[12px] mt-1" style={{ color: 'var(--danger)' }}>От 2 до 8 км/ч или пусто.</span>}
              </label>
              <label className="block">
                <span className="ui-label">База приписки</span>
                <select className="ui-input mt-1.5" value={baseId} onChange={e => setBaseId(e.target.value)}>
                  {availableFacilities.map(fac => <option key={fac.id} value={fac.id}>{fac.name}</option>)}
                </select>
              </label>
              {!isBusy && (
                <label className="flex items-center gap-2.5 text-[13px] cursor-pointer">
                  <input type="checkbox" checked={hasVehicle} disabled={!!worker.borrowedVehicleFrom} onChange={e => setHasVehicle(e.target.checked)} />
                  <span>Закреплён спецавтомобиль <span style={{ color: 'var(--text-3)' }}>({getRegulation().vehicleKmH} км/ч вместо {getRegulation().walkKmH} пешком)</span></span>
                </label>
              )}
              <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                Переместить сотрудника — перетащите его маркер на карте.
              </div>
              <div className="flex gap-2">
                <button type="button" className="ui-btn flex-1" onClick={() => setEditOpen(false)}>Отмена</button>
                <button type="submit" className="ui-btn ui-btn-primary flex-1" disabled={!ratingsValid || !walkValid}>Сохранить</button>
              </div>
            </form>
          )}
        </div>
      </div>

      {qrZoomed && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn"
          role="dialog"
          aria-modal="true"
          onClick={() => setQrZoomed(false)}
        >
          <div
            className="ui-panel max-w-[360px] w-full p-5 flex flex-col items-center text-center space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between pb-1.5 border-b border-[var(--border)]">
              <div className="text-left min-w-0">
                <div className="text-[14px] font-bold truncate">{worker.fullName ?? worker.name}</div>
                <div className="text-[12px] truncate" style={{ color: 'var(--text-3)' }}>
                  ID: <span className="num font-semibold">{shiftId ?? worker.id}</span>
                  {shiftRoom && <> · смена <span className="num font-semibold">{shiftRoom}</span></>}
                  {shiftPin && <> · PIN <span className="num font-semibold">{shiftPin}</span></>}
                </div>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn-icon shrink-0 ml-2"
                onClick={() => setQrZoomed(false)}
                aria-label="Закрыть"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-white rounded-xl shadow-lg">
              <QrCode value={appUrl} size={256} title={`Вход в приложение: ${worker.name}`} />
            </div>

            <div className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
              Наведите камеру телефона на QR-код для входа в приложение инженера
            </div>

            <button
              type="button"
              className="ui-btn w-full justify-center"
              onClick={() => setQrZoomed(false)}
            >
              Закрыть
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

/** Полоса этапов: точки «Вызов → Выезд → У борта → Готово» с временем и заполнением по прогрессу */
const StageBar: React.FC<{ stages: Stage[]; progress: number }> = ({ stages, progress }) => {
  const pct = Math.max(0, Math.min(1, progress / (stages.length - 1))) * 100;
  return (
    <div className="pt-1">
      <div className="relative h-1.5 rounded-full mx-2" style={{ background: 'var(--surface-3)' }}>
        <div className="absolute left-0 top-0 h-full rounded-full" style={{ width: `${pct}%`, background: 'var(--accent)' }} />
        {stages.map((s, i) => (
          <span
            key={s.label}
            className="absolute top-1/2 w-3 h-3 rounded-full -translate-x-1/2 -translate-y-1/2 border-2"
            style={{ left: `${(i / (stages.length - 1)) * 100}%`, background: s.done || i / (stages.length - 1) * 100 <= pct ? 'var(--accent)' : 'var(--surface)', borderColor: 'var(--accent)' }}
          />
        ))}
      </div>
      <div className="grid grid-cols-4 mt-2 text-[11.5px]">
        {stages.map((s, i) => (
          <div key={s.label} className={i === 0 ? 'text-left' : i === stages.length - 1 ? 'text-right' : 'text-center'}>
            <div style={{ color: 'var(--text-3)' }}>{s.label}</div>
            <div className="num font-semibold">{s.at != null ? formatSimClock(s.at) : '—'}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default WorkerCard;
