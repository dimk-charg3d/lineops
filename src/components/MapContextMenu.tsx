/**
 * Меню правой кнопки мыши на живой карте: ограничения участка (отдельно для транспорта и для
 * пеших), закрытие стоянки, остановка поезда МТК и вызов к борту вне стоянки. Схема и смена
 * при этом не меняются: ограничение действует сразу, пересчитываются только те, кого оно касается.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Ban, Car, CloudSun, Flame, Footprints, Plane, PlaneLanding, ShieldCheck, Siren, TrainFront, Unlock } from 'lucide-react';
import type { Closure, ClosureFor, WeatherMode } from '../types';
import type { ClosureTarget } from '../services/closureTarget';
import { WEATHER_ORDER, WEATHER_PROFILES } from '../core/weather';

export interface MapMenuState {
  x: number;
  y: number;
  screen: { x: number; y: number };
  /** Что под курсором можно ограничить (стоянка или участок дороги); null — пустое поле */
  target: ClosureTarget | null;
  /** Под курсором стоянка или база: вызов «вне стоянки» здесь не предлагается */
  occupied: boolean;
}

/** Ограничение для выбранного участка: что закрыть и для кого */
export interface ClosureRequest extends ClosureTarget { for: ClosureFor }

const WHO_LABEL: Record<ClosureFor, string> = { ALL: 'для всех', VEHICLE: 'для транспорта', WALK: 'для пеших' };
export const closureWhoLabel = (c: Pick<Closure, 'for' | 'kind'>): string => (c.kind === 'STAND' ? '' : WHO_LABEL[c.for ?? 'ALL']);

export const MapContextMenu: React.FC<{
  menu: MapMenuState;
  closures: Closure[];
  /** На своей схеме дороги общие для пеших и машин: ограничение только «для всех» */
  separateModes: boolean;
  weatherMode?: WeatherMode;
  onWeatherChange?: (mode: WeatherMode) => void;
  onClose: (req: ClosureRequest) => void;
  onOpen: (closureId: string) => void;
  onOffStand: () => void;
  /** ЧС: объявить (окно выбора) или, если уже объявлена, отбой */
  emergencyActive?: boolean;
  onEmergency?: () => void;
  onClearEmergency?: () => void;
  showAircraft?: boolean;
  onToggleAircraft?: () => void;
  showHeat?: boolean;
  onToggleHeat?: () => void;
  onDismiss: () => void;
}> = ({ menu, closures, separateModes, weatherMode, onWeatherChange, onClose, onOpen, onOffStand, emergencyActive, onEmergency, onClearEmergency, showAircraft, onToggleAircraft, showHeat, onToggleHeat, onDismiss }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(menu.screen);

  // Меню не уходит за край экрана
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.min(menu.screen.x, window.innerWidth - r.width - 8), y: Math.min(menu.screen.y, window.innerHeight - r.height - 8) });
  }, [menu.screen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onDismiss(); };
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onDismiss(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown, true); };
  }, [onDismiss]);

  const t = menu.target;
  // Действующие ограничения на этом месте: их можно снять отсюда же
  const active = t ? closures.filter(c => c.kind === t.kind && c.targets.some(id => t.targets.includes(id))) : [];
  const closedFor = new Set(active.map(c => c.for ?? 'ALL'));
  const isTunnel = !!t && t.kind === 'ROAD' && /МТК/.test(t.label);
  const can = (who: ClosureFor) => !closedFor.has('ALL') && !closedFor.has(who);

  const item = (key: string, icon: React.ReactNode, label: string, onClick: () => void, hint?: string) => (
    <button key={key} role="menuitem" className="w-full flex items-start gap-2.5 px-3 py-2 text-left text-[13px] rounded-md hover:bg-[var(--surface-2)]" onClick={onClick}>
      <span className="mt-0.5 shrink-0" style={{ color: 'var(--text-2)' }}>{icon}</span>
      <span className="min-w-0">
        <span className="block">{label}</span>
        {hint && <span className="block text-[11.5px]" style={{ color: 'var(--text-3)' }}>{hint}</span>}
      </span>
    </button>
  );
  const items: React.ReactNode[] = [];
  if (t) {
    for (const c of active) {
      items.push(item(`open-${c.id}`, <Unlock className="w-4 h-4" />, `Открыть ${closureWhoLabel(c)}`.trim(), () => onOpen(c.id), c.reason));
    }
    if (t.kind === 'STAND') {
      if (active.length === 0) items.push(item('stand', <Ban className="w-4 h-4" />, 'Закрыть стоянку…', () => onClose({ ...t, for: 'ALL' }), 'Новые вызовы сюда не создаются, бригады в пути вернутся'));
    } else if (isTunnel) {
      if (can('WALK')) items.push(item('mtk', <TrainFront className="w-4 h-4" />, 'Остановить поезд МТК…', () => onClose({ ...t, label: 'Поезд МТК', for: 'WALK' }), 'Машинам тоннель закрыт всегда: север и юг будут разрезаны'));
    } else if (separateModes) {
      if (can('VEHICLE')) items.push(item('veh', <Car className="w-4 h-4" />, 'Закрыть для транспорта…', () => onClose({ ...t, for: 'VEHICLE' }), 'Пешие проходят, машины в объезд'));
      if (can('WALK')) items.push(item('walk', <Footprints className="w-4 h-4" />, 'Закрыть для пеших…', () => onClose({ ...t, for: 'WALK' }), 'Машины проезжают, пешие в обход'));
      if (!closedFor.has('ALL')) items.push(item('all', <Ban className="w-4 h-4" />, 'Закрыть для всех…', () => onClose({ ...t, for: 'ALL' })));
    } else if (!closedFor.has('ALL')) {
      items.push(item('all', <Ban className="w-4 h-4" />, 'Закрыть участок…', () => onClose({ ...t, for: 'ALL' }), 'На своей схеме дороги общие для пеших и машин'));
    }
  }
  const emergencyItem = emergencyActive
    ? onClearEmergency && item('emergency-off', <ShieldCheck className="w-4 h-4" />, 'Отбой ЧС', onClearEmergency, 'Вызовы снова в подборе, люди — на базы')
    : onEmergency && item('emergency', <span style={{ color: 'var(--danger)' }}><Siren className="w-4 h-4" /></span>, 'ЧС…', onEmergency, 'Воздушная опасность, пожар, предмет, гроза: всех в укрытия');
  if (!menu.occupied) {
    items.push(item('offstand', <PlaneLanding className="w-4 h-4" />, 'Борт вне стоянки: вызов сюда…', onOffStand, 'Рулёжка, полоса или перрон без стоянки'));
  }

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Действия на карте"
      className="ui-panel fixed z-50 w-[280px] p-1"
      style={{ left: pos.x, top: pos.y, boxShadow: 'var(--shadow)' }}
      onContextMenu={e => e.preventDefault()}
    >
      {t && (
        <div className="px-3 pt-2 pb-1">
          <div className="ui-label">Ограничения</div>
          <div className="text-[13px] font-semibold truncate" title={t.label}>{isTunnel ? 'Тоннель МТК · поезд' : t.label}</div>
        </div>
      )}
      {items.length > 0 ? items : <div className="px-3 py-2 text-[13px]" style={{ color: 'var(--text-3)' }}>Здесь нечего ограничить: ближе к дороге или стоянке</div>}
      {emergencyItem && (
        <>
          <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
          {emergencyItem}
        </>
      )}
      {(onToggleAircraft || onToggleHeat) && (
        <>
          <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
          <div className="px-1 py-0.5 space-y-0.5">
            {onToggleAircraft && (
              <button
                type="button"
                className="w-full flex items-center justify-between px-2.5 py-1.5 text-left text-[13px] rounded-md hover:bg-[var(--surface-2)] transition-colors cursor-pointer"
                onClick={() => { onToggleAircraft(); }}
                role="switch"
                aria-checked={showAircraft}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Plane className="w-4 h-4" style={{ color: showAircraft ? 'var(--accent)' : 'var(--text-3)' }} />
                  <span className="truncate">Самолёты на карте</span>
                </div>
                <span className="num text-[11px] px-1.5 py-0.5 rounded font-medium" style={{ color: showAircraft ? 'var(--accent)' : 'var(--text-3)', background: showAircraft ? 'rgba(56,189,248,0.12)' : 'transparent' }}>
                  {showAircraft ? 'вкл' : 'выкл'}
                </span>
              </button>
            )}
            {onToggleHeat && (
              <button
                type="button"
                className="w-full flex items-center justify-between px-2.5 py-1.5 text-left text-[13px] rounded-md hover:bg-[var(--surface-2)] transition-colors cursor-pointer"
                onClick={() => { onToggleHeat(); }}
                role="switch"
                aria-checked={showHeat}
                title="Где вызовы вероятнее всего: размер бортов, плотность стоянок, близость к полосе. По этой карте расставляются люди"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Flame className="w-4 h-4" style={{ color: showHeat ? 'var(--accent)' : 'var(--text-3)' }} />
                  <span className="truncate">Тепловая карта стоянок</span>
                </div>
                <span className="num text-[11px] px-1.5 py-0.5 rounded font-medium" style={{ color: showHeat ? 'var(--accent)' : 'var(--text-3)', background: showHeat ? 'rgba(56,189,248,0.12)' : 'transparent' }}>
                  {showHeat ? 'вкл' : 'выкл'}
                </span>
              </button>
            )}
          </div>
        </>
      )}
      {weatherMode && onWeatherChange && (
        <>
          <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
          <div className="px-3 pt-1.5 pb-2">
            <div className="flex items-center justify-between mb-1.5">
              <span className="ui-label flex items-center gap-1.5">
                <CloudSun className="w-3.5 h-3.5" style={{ color: weatherMode === 'CLEAR' ? 'var(--text-3)' : 'var(--accent)' }} />
                Погода
              </span>
              <span className="text-[11.5px] font-semibold" style={{ color: weatherMode === 'CLEAR' ? 'var(--text-3)' : 'var(--accent-text)' }}>
                {WEATHER_PROFILES[weatherMode].label}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {WEATHER_ORDER.map(m => {
                const active = m === weatherMode;
                const shortLabel = m === 'BLIZZARD' ? 'Снег' : WEATHER_PROFILES[m].label;
                return (
                  <button
                    key={m}
                    type="button"
                    className={`py-1 text-[11px] font-medium rounded transition-colors text-center cursor-pointer ${
                      active ? 'text-white font-semibold shadow-sm' : 'hover:bg-[var(--surface-2)] text-[var(--text-2)]'
                    }`}
                    style={active ? { background: 'var(--accent)' } : { background: 'var(--surface-1)' }}
                    onClick={() => {
                      onWeatherChange(m);
                      onDismiss();
                    }}
                    title={`${WEATHER_PROFILES[m].label} — ${WEATHER_PROFILES[m].effect}`}
                  >
                    {shortLabel}
                  </button>
                );
              })}
            </div>
            <div className="mt-1.5 text-[11px] leading-tight" style={{ color: 'var(--text-3)' }}>
              {WEATHER_PROFILES[weatherMode].effect}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
