/**
 * ============================================================================
 * КОМПОНЕНТ КАРТЫ ПЕРРОНА (CANVAS MAP)
 * ----------------------------------------------------------------------------
 * Контейнер HTML5 Canvas: передает события мыши (перетаскивание, колесо,
 * клик) в движок useCanvasEngine и рисует поверх карты кнопки вида, легенду
 * и всплывающую подсказку по объекту под курсором.
 * ============================================================================
 */

import React from 'react';
import { Worker, OtoTask, ThemeMode, WeatherMode, DayPart, AirportElement, AirportConnection, AirfieldMode, Stand, Closure, EmergencyZone } from '../types';
import { useCanvasEngine } from '../hooks';
import type { Courier } from '../services/partsLogistics';
import { STATUS_COLORS, STATUS_LEGEND } from '../constants/mapPalette';
import type { AirfieldDecor } from '../services/airportBuilder';
import { getRegulation } from '../services/regulation';
import type { MapUnderlay } from '../services/mapUnderlay';

/** Ширина рабочей панели и телефона вместе с отступами — карта вписывается между ними */
const RIGHT_PANEL_INSET = 404;
const PHONE_INSET = 344;
/** Панель «Готовность» слева: 360 px и отступ */
const COVERAGE_INSET = 376;

interface CanvasMapProps {
  workersRef: React.MutableRefObject<Worker[]>;
  /** Шаттлы ЗИП */
  couriersRef?: React.MutableRefObject<Courier[]>;
  simClockRef?: React.MutableRefObject<{ sim: number; rate: number } | null>;
  /** Счётчик изменений данных смены: canvas перерисовывается по нему даже на паузе */
  visualRevRef?: React.MutableRefObject<number>;
  /** Смена на паузе: постоянный rAF-цикл отрисовки выключен */
  paused?: boolean;
  tasksRef: React.MutableRefObject<OtoTask[]>;
  selectedStandId: string | null;
  onSelectStand: (standId: string) => void;
  customElements?: AirportElement[];
  customConnections?: AirportConnection[];
  /** Оформление аэродрома из OSM: с ним свой полигон рисуется как Шереметьево */
  customDecor?: AirfieldDecor;
  closures?: Closure[];
  closurePreview?: { x: number; y: number }[];
  /** ЧС: зона (действующая или выбираемая) и укрытия */
  emergencyZone?: EmergencyZone | null;
  emergencyPreview?: boolean;
  emergencyShelters?: { x: number; y: number; label: string }[];
  /** Панель закрытий поверх карты */
  overlay?: React.ReactNode;
  /** Кнопки слева сверху над картой: ограничения, готовность */
  viewTools?: React.ReactNode;
  /** Подложка под картой (картинка, тумблер, подгонка) */
  underlay?: MapUnderlay | null;
  airfieldMode?: AirfieldMode;
  theme: ThemeMode;
  weatherMode?: WeatherMode;
  dayPart?: DayPart;
  isDevMode: boolean;
  showMapSublayer: boolean;
  /** Слой «Готовность»: подсветка стоянок по регламенту SLA */
  showCoverageLayer?: boolean;
  /** Самолёты у стоянок (меню «Ещё») */
  showAircraft?: boolean;
  /** Тепловая карта стоянок */
  showHeatLayer?: boolean;
  standCoverages?: any[];
  isPhoneOpen?: boolean;
  onSelectWorker?: (worker: Worker) => void;
  /** Свободного сотрудника перетащили мышью в новую точку (проценты карты) */
  onMoveWorker?: (worker: Worker, x: number, y: number) => void;
  /** Если задано — карта в режиме указания точки: клик возвращает координаты */
  onPickPoint?: (x: number, y: number) => void;
  /** Подсказка поверх карты в режиме указания точки */
  pickHint?: string;
  onCancelPick?: () => void;
  /** Фантомные стоянки: борты вне стоянки */
  phantoms?: Stand[];
  /** Клик по пустому месту поля: предложение «борт вне стоянки» */
  onFieldClick?: (x: number, y: number, screen: { x: number; y: number }) => void;
  /** Правая кнопка мыши: меню ограничений и вызова вне стоянки */
  onMapContextMenu?: (x: number, y: number, screen: { x: number; y: number }, hit: { standId?: string; onFacility: boolean }) => void;
}

/** Легенда покрытия по действующему нормативу: «на грани» — последние 3 минуты (как в services/coverage) */
const coverageLegend = (sla: number): { color: string; label: string }[] => [
  { color: '#22c55e', label: `Покрыто (≤${sla - 3} мин)` },
  { color: '#f59e0b', label: `На грани (${sla - 3}–${sla} мин)` },
  { color: '#ef4444', label: `Не успевают (>${sla} мин)` }
];

/** Сколько людей показывать в подсказке базы: остальные — в панели */
const TOOLTIP_PEOPLE = 10;

const TOOLTIP_KIND: Record<string, string> = { WORKER: 'Сотрудник', STAND: 'Стоянка', FACILITY: 'База' };

const areCanvasMapPropsEqual = (prev: CanvasMapProps, next: CanvasMapProps): boolean => {
  if (prev.selectedStandId !== next.selectedStandId) return false;
  if (prev.airfieldMode !== next.airfieldMode) return false;
  if (prev.theme !== next.theme) return false;
  if (prev.weatherMode !== next.weatherMode) return false;
  if (prev.dayPart !== next.dayPart) return false;
  if (prev.isDevMode !== next.isDevMode) return false;
  if (prev.paused !== next.paused) return false;
  if (prev.visualRevRef !== next.visualRevRef) return false;
  if (prev.showMapSublayer !== next.showMapSublayer) return false;
  if (prev.showCoverageLayer !== next.showCoverageLayer) return false;
  if (prev.showAircraft !== next.showAircraft) return false;
  if (prev.showHeatLayer !== next.showHeatLayer) return false;
  if (prev.isPhoneOpen !== next.isPhoneOpen) return false;
  if (prev.pickHint !== next.pickHint) return false;
  if (prev.emergencyPreview !== next.emergencyPreview) return false;
  if (prev.underlay !== next.underlay) return false;
  if (prev.closures !== next.closures) return false;
  if (prev.closurePreview !== next.closurePreview) return false;
  if (prev.emergencyZone !== next.emergencyZone) return false;
  if (prev.emergencyShelters !== next.emergencyShelters) return false;
  if (prev.customElements !== next.customElements) return false;
  if (prev.customConnections !== next.customConnections) return false;
  if (prev.customDecor !== next.customDecor) return false;
  if (prev.phantoms !== next.phantoms) return false;
  if (prev.standCoverages !== next.standCoverages) return false;
  if (prev.overlay !== next.overlay) return false;
  if (prev.viewTools !== next.viewTools) return false;
  if (prev.onPickPoint !== next.onPickPoint) return false;
  if (prev.onCancelPick !== next.onCancelPick) return false;
  if (prev.onSelectStand !== next.onSelectStand) return false;
  if (prev.onSelectWorker !== next.onSelectWorker) return false;
  if (prev.onMoveWorker !== next.onMoveWorker) return false;
  if (prev.onFieldClick !== next.onFieldClick) return false;
  if (prev.onMapContextMenu !== next.onMapContextMenu) return false;
  return true;
};

const CanvasMapComponent: React.FC<CanvasMapProps> = (props) => {
  const { isPhoneOpen = false } = props;
  const {
    containerRef,
    canvasRef,
    hoverTooltip,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleMouseLeave,
    handleClick,
    handleContextMenu,
    isDraggingWorker
  } = useCanvasEngine({
    ...props,
    viewInsets: { left: isPhoneOpen ? PHONE_INSET : props.showCoverageLayer ? COVERAGE_INSET : 0, right: RIGHT_PANEL_INSET }
  });

  return (
    <div
      ref={containerRef}
      className={`relative h-full w-full overflow-hidden select-none ${props.onPickPoint ? 'cursor-crosshair' : isDraggingWorker ? 'cursor-grabbing' : 'cursor-grab active:cursor-grabbing'}`}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseLeave}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      <canvas ref={canvasRef} className="block w-full h-full" />

      {/* Кнопки вида */}
      <div className="absolute top-3 left-3 z-10 flex items-center gap-2" onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onMouseEnter={handleMouseLeave}>
        {props.viewTools}
      </div>

      {props.overlay}

      {/* Режим указания точки */}
      {props.onPickPoint && (
        <div className="ui-panel absolute top-14 left-3 z-10 px-3 py-2 flex items-center gap-3 text-[13px]" style={{ borderColor: 'var(--accent)' }} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
          <span className="font-medium">{props.pickHint || 'Кликните точку на карте'}</span>
          <button className="ui-btn ui-btn-sm" onClick={props.onCancelPick}>Отмена</button>
        </div>
      )}

      {/* Легенда */}
      {!isPhoneOpen && (
        <div className="ui-panel absolute bottom-3 left-3 z-10 px-3 py-2.5 flex items-center gap-4 text-[12px]" style={{ color: 'var(--text-2)' }}>
          {(props.showCoverageLayer
            ? coverageLegend(getRegulation().slaMinutes)
            : STATUS_LEGEND.map(l => ({ color: STATUS_COLORS[props.theme][l.key], label: l.label, square: l.square }))
          ).map((item: { color: string; label: string; square?: boolean }) => (
            <span key={item.label} className="flex items-center gap-1.5 whitespace-nowrap">
              <span className={item.square ? 'w-3 h-2.5 rounded-[3px]' : 'w-2.5 h-2.5 rounded-full'} style={{ background: item.color }} />
              {item.label}
            </span>
          ))}
        </div>
      )}

      {/* Подсказка по объекту под курсором */}
      {hoverTooltip && (
        <div
          className="ui-panel fixed z-50 pointer-events-none p-3 min-w-[240px] max-w-[320px] text-[12.5px]"
          style={{
            left: `${Math.min(window.innerWidth - 340, hoverTooltip.x + 18)}px`,
            // Список людей выше обычной подсказки: не должен уйти за низ экрана
            top: `${Math.min(window.innerHeight - 220 - Math.min(hoverTooltip.people?.length ?? 0, TOOLTIP_PEOPLE) * 22, hoverTooltip.y + 18)}px`
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[14px] font-semibold">{hoverTooltip.title}</span>
            <span className="ui-tag">{TOOLTIP_KIND[hoverTooltip.type]}</span>
          </div>
          <div className="mt-0.5" style={{ color: 'var(--text-3)' }}>{hoverTooltip.subtitle}</div>
          <div className="mt-2 space-y-1">
            {hoverTooltip.details.map((d, idx) => (
              <div key={idx} className="flex justify-between gap-3">
                <span style={{ color: 'var(--text-3)' }}>{d.label}</span>
                <span className="font-medium text-right">{d.value}</span>
              </div>
            ))}
          </div>
          {hoverTooltip.people && (
            <div className="mt-2">
              <div className="ui-label mb-1">Сейчас на базе · <span className="num">{hoverTooltip.people.length}</span></div>
              {hoverTooltip.people.length === 0 && <div style={{ color: 'var(--text-3)' }}>Никого</div>}
              <div className="space-y-0.5">
                {hoverTooltip.people.slice(0, TOOLTIP_PEOPLE).map((p, idx) => (
                  <div key={idx} className="flex items-baseline gap-2">
                    <span className="ui-tag num shrink-0">{p.code}</span>
                    <span className="truncate">{p.name}</span>
                  </div>
                ))}
              </div>
              {hoverTooltip.people.length > TOOLTIP_PEOPLE && (
                <div className="mt-1" style={{ color: 'var(--text-3)' }}>И ещё {hoverTooltip.people.length - TOOLTIP_PEOPLE}: все во вкладке «Смена»</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const CanvasMap = React.memo(CanvasMapComponent, areCanvasMapPropsEqual);

export default CanvasMap;
