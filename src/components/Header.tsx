/**
 * ============================================================================
 * ВЕРХНЯЯ ПАНЕЛЬ ДИСПЕТЧЕРА (HEADER)
 * ----------------------------------------------------------------------------
 * Слева направо — в порядке, в котором диспетчер ими пользуется:
 *   1. Где работаем: Шереметьево или собственный полигон (и вход в редактор).
 *   2. Время: пуск/пауза, скорость, часы смены.
 *   3. Что проверяем: предзагруженные сценарии, снегопад.
 *   4. Что происходит: вызовы в работе, в очереди, доля прибытий ≤ 15 минут.
 *   5. Телефон инженера и меню «Ещё»: состав смены, журнал ТО, график, проверка
 *      алгоритма, погода METAR, тема и роль — то, что нужно не каждую минуту.
 * ============================================================================
 */

import React, { useEffect, useRef, useState } from 'react';
import { ThemeMode, WeatherMode, DayPart, AirfieldMode, DispatchStat, OtoTask } from '../types';
import { SCENARIOS } from './scenarioList';
import { formatSimClock } from '../utils/time';
import { Role, ROLE_LABEL, can, deniedReason } from '../core/roles';
import { WEATHER_ORDER, WEATHER_PROFILES } from '../core/weather';
import { DAY_PART_PROFILES, timeOfDay } from '../core/dayPart';
import { SVO_STANDS } from '../constants';
import { SVO_OSM_NAME } from '../services/svoOsmModel';
import { QrCode } from './QrCode';
import { Logo } from './Logo';
import { getRegulation } from '../services/regulation';
import { botLink, leadStart, TELEGRAM_BOT } from '../utils/telegram';
import {
  Sun, Moon, Pause, Play, Presentation, Users, Clock, ChevronDown, BarChart3, PencilRuler, Smartphone, ListChecks, GanttChart, Cloud, CloudSun, Menu, Check, Send, Power, Plane, NotebookText, History, Flame, Link2, Trophy, UserCheck, MessageSquare } from 'lucide-react';

interface HeaderProps {
  tasks: OtoTask[];
  dispatchStats: DispatchStat[];
  simSpeed: number;
  onSimSpeedChange: (speed: number) => void;
  isPaused: boolean;
  onTogglePause: () => void;
  simClockSec: number;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
  /** Самолёты на карте: прилетают на вызов и улетают после обслуживания */
  showAircraft: boolean;
  onToggleAircraft: () => void;
  showHeat: boolean;
  onToggleHeat: () => void;
  airfieldMode: AirfieldMode;
  onSetAirfieldMode: (mode: AirfieldMode) => void;
  onOpenLocationBuilder: () => void;
  /** Название загруженного аэропорта: вместо «Свой полигон» */
  customAirfieldName?: string;
  /** Открыть запасную модель Шереметьево из OpenStreetMap */
  onOpenSvoOsm: () => void;
  onRunScenario: (scenarioId: string) => void;
  weatherMode: WeatherMode;
  onWeatherChange: (mode: WeatherMode) => void;
  /** День или ночь по часам смены: наступает сам, вручную не переключается */
  dayPart: DayPart;
  /** Час суток, с которого стартовала смена */
  shiftStartHour: number;
  /** Погода по сводке METAR аэродрома — есть только при работе с сервером */
  onOpenAnalytics: () => void;
  /** Диаграмма Ганта: ожидание, путь и работы по каждой заявке */
  onOpenTimeline?: () => void;
  /** Архив схем полигона: прежние версии и схема по умолчанию */
  onOpenSchemes?: () => void;
  /** Журнал ТО смены: записи по вызовам и CRS */
  onOpenTechLog?: () => void;
  onOpenShiftConfig: () => void;
  onOpenRegulation: () => void;
  onOpenIntegration: () => void;
  onOpenContest?: () => void;
  workerCount: number;
  isPhoneOpen: boolean;
  onTogglePhone: () => void;
  /** Число уведомлений, ожидающих ответа сотрудника */
  pendingNotifications: number;
  isChatOpen?: boolean;
  onToggleChat?: () => void;
  unreadChatCount?: number;
  role: Role;
  onRoleChange: (role: Role) => void;
  /** Режим работы: автомат или полуавтомат (бригаду одобряет диспетчер) */
  dispatchMode?: 'AUTO' | 'SEMI';
  onSetDispatchMode?: (mode: 'AUTO' | 'SEMI') => void;
  /** Профиль оператора данного устройства */
  operatorProfile?: { fullName: string; shortName: string; tabNo: string; role: 'SHIFT_LEAD' | 'DISPATCHER' } | null;
  onOpenOperatorModal?: () => void;
  /** Сервер LineOps: показывается, только если он на связи */
  server?: {
    /** Логин вошедшего; null — вход не выполнен */
    user: string | null;
    status: 'connecting' | 'open' | 'closed' | 'denied' | 'room_closed' | 'preempted' | null;
    /** Код своей смены на сервере (K7Q2); null — работаем в этой вкладке */
    room?: string | null;
    /** Почему смену начать не удалось */
    roomError?: string | null;
    /** Завершить смену: итоги в бот, всех отвязать, начать новую */
    onEndShift?: () => void;
    /** Тестовый стенд: вход без пароля, роль переключается входом под другой учётной записью */
    openStand?: boolean;
    /** Кто сейчас за пультом этой смены (несколько человек могут вести одну смену) */
    desks?: { login: string; role: string; count: number; devices?: string[] }[];
    /** Код и PIN смены для карточки: начальник сообщает их диспетчерам */
    loadAccess?: () => Promise<{ pin: string | null } | null>;
    /** Отпечаток этого устройства (#7F3A) и его описание */
    device?: string | null;
    deviceName?: string | null;
    /** Архив закрытых смен: итоги, события, продолжение */
    onOpenArchive?: () => void;
    /** Присоединиться к идущей смене по коду; возвращает текст ошибки или null, если вошли */
    onJoin?: (code: string) => Promise<string | null>;
    /** Смена уже ведётся в другой диспетчерской */
    notHost: boolean;
    onLoginClick: () => void;
    onLogout: () => void;
  };
}

const SPEEDS = [1, 5, 20];

export const Header: React.FC<HeaderProps> = ({
  tasks,
  dispatchStats,
  simSpeed,
  onSimSpeedChange,
  isPaused,
  onTogglePause,
  simClockSec,
  theme,
  onToggleTheme,
  showAircraft,
  onToggleAircraft,
  showHeat,
  onToggleHeat,
  airfieldMode,
  onSetAirfieldMode,
  onOpenLocationBuilder,
  customAirfieldName,
  onOpenSvoOsm,
  onRunScenario,
  weatherMode,
  onWeatherChange,
  dayPart,
  shiftStartHour,
  onOpenAnalytics,
  onOpenTimeline,
  onOpenSchemes,
  dispatchMode = 'AUTO',
  onSetDispatchMode,
  onOpenTechLog,
  onOpenShiftConfig,
  onOpenRegulation,
  onOpenIntegration,
  onOpenContest,
  workerCount,
  isPhoneOpen,
  onTogglePhone,
  pendingNotifications,
  isChatOpen = false,
  onToggleChat,
  unreadChatCount = 0,
  role,
  onRoleChange,
  operatorProfile,
  onOpenOperatorModal,
  server
}) => {
  const svoOsmOpen = airfieldMode === 'CUSTOM' && customAirfieldName === SVO_OSM_NAME;
  const [isScenarioOpen, setIsScenarioOpen] = useState(false);
  const scenarioRef = useRef<HTMLDivElement>(null);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [isWeatherOpen, setIsWeatherOpen] = useState(false);
  const weatherRef = useRef<HTMLDivElement>(null);
  const [leadQrOpen, setLeadQrOpen] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  useEffect(() => { if (!isMoreOpen) { setLeadQrOpen(false); setConfirmEnd(false); } }, [isMoreOpen]);
  const moreRef = useRef<HTMLDivElement>(null);
  // Карточка смены: код, кто за пультом, выход. Раньше клик по кнопке смены сразу выходил из системы
  const [isShiftOpen, setIsShiftOpen] = useState(false);
  const shiftRef = useRef<HTMLDivElement>(null);
  const [shiftPin, setShiftPin] = useState<string | null>(null);
  const [pinShown, setPinShown] = useState(false);
  useEffect(() => {
    if (!isShiftOpen || !server?.loadAccess) return;
    let alive = true;
    void server.loadAccess().then(a => { if (alive) setShiftPin(a?.pin ?? null); });
    return () => { alive = false; setPinShown(false); };
  }, [isShiftOpen, server?.room]); // eslint-disable-line react-hooks/exhaustive-deps

  // Выпадающие меню закрываются кликом вне них
  useEffect(() => {
    if (!isScenarioOpen && !isMoreOpen && !isWeatherOpen && !isShiftOpen) return;
    const onDown = (e: MouseEvent) => {
      if (scenarioRef.current && !scenarioRef.current.contains(e.target as Node)) setIsScenarioOpen(false);
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setIsMoreOpen(false);
      if (weatherRef.current && !weatherRef.current.contains(e.target as Node)) setIsWeatherOpen(false);
      if (shiftRef.current && !shiftRef.current.contains(e.target as Node)) setIsShiftOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [isScenarioOpen, isMoreOpen, isWeatherOpen, isShiftOpen]);

  const menuItem = 'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-[13px] cursor-pointer transition-colors hover:bg-[var(--surface-2)] disabled:opacity-50 disabled:cursor-not-allowed';

  const active = tasks.filter(t => t.status === 'DISPATCHED' || t.status === 'WORKING').length;
  const queued = tasks.filter(t => t.status === 'QUEUED' && !t.emergencyHold).length;
  // На паузе ЧС — отдельно: это не нехватка людей, а решение диспетчера
  const held = tasks.filter(t => t.status === 'QUEUED' && t.emergencyHold).length;
  // Предложено отложить по MEL: ждут решения MCC (начальника смены)
  const mccPending = tasks.filter(t => t.status !== 'COMPLETED' && t.mcc?.phase === 'PENDING').length;
  const within = dispatchStats.length > 0
    ? Math.round((dispatchStats.filter(s => s.within15).length / dispatchStats.length) * 100)
    : null;
  const weather = WEATHER_PROFILES[weatherMode] ?? WEATHER_PROFILES.CLEAR;

  return (
    <header
      className="h-14 shrink-0 px-3 flex items-center gap-2.5 relative z-40 border-b"
      style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      {/* 1. Знак (на широком экране — со словом) и выбор аэродрома */}
      <div className="shrink-0 flex items-center" style={{ color: 'var(--text)' }} title={`LineOps · диспетчер ОТО · версия ${__APP_VERSION__}`}>
        <span data-splash-target="mark" className="min-[1760px]:hidden"><Logo height={30} withName={false} /></span>
        <span data-splash-target="full" className="hidden min-[1760px]:inline-flex"><Logo height={30} caption={`диспетчер ОТО · ${__APP_VERSION__}`} /></span>
      </div>

      <div className="ui-seg shrink-0" role="tablist" aria-label="Аэродром">
        <button data-active={airfieldMode === 'SVO'} onClick={() => onSetAirfieldMode('SVO')} title={`Перрон Шереметьево по официальной схеме АО «МАШ» № 4-02: ${SVO_STANDS.length} стоянок, служебные дороги и тоннель`}>
          SVO
        </button>
        <button data-active={airfieldMode === 'CUSTOM'} onClick={() => onSetAirfieldMode('CUSTOM')} title={customAirfieldName ? `${customAirfieldName}: аэропорт из OpenStreetMap` : 'Собственная схема перрона из редактора'}>
          {customAirfieldName
            ? <span className="max-w-[140px] truncate inline-block align-bottom">{customAirfieldName}</span>
            : <><span className="hidden min-[1600px]:inline">Свой полигон</span><span className="min-[1600px]:hidden">Свой</span></>}
        </button>
      </div>
      <div className="w-px h-6 shrink-0" style={{ background: 'var(--border)' }} />

      {/* 2. Время симуляции */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          className={`ui-btn ui-btn-icon ${isPaused ? 'ui-btn-primary' : ''}`}
          onClick={onTogglePause}
          title={isPaused ? 'Продолжить (Пробел)' : 'Пауза (Пробел)'}
          aria-label={isPaused ? 'Продолжить' : 'Пауза'}
        >
          {isPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
        </button>
        {/* Одна кнопка: ×1 → ×5 → ×20 → ×1 (клавиши 1, 2, 3 — сразу нужная скорость) */}
        <button
          className="ui-btn num shrink-0"
          style={{ minWidth: 48, justifyContent: 'center' }}
          onClick={() => onSimSpeedChange(SPEEDS[(SPEEDS.indexOf(simSpeed) + 1) % SPEEDS.length])}
          title={`Скорость симуляции ×${simSpeed}: во сколько раз быстрее реального времени. Нажмите — ×${SPEEDS[(SPEEDS.indexOf(simSpeed) + 1) % SPEEDS.length]} (клавиши 1, 2, 3)`}
          aria-label={`Скорость ×${simSpeed}`}
        >
          ×{simSpeed}
        </button>
        {/* Время суток не выносим отдельной плашкой: оно в подсказке к часам смены */}
        <div
          className="num text-[13px] w-[68px]"
          style={{ color: isPaused ? 'var(--warn)' : 'var(--text-2)' }}
          title={`Время с начала смены. Сейчас ${timeOfDay(shiftStartHour, simClockSec)}, ${DAY_PART_PROFILES[dayPart].label.toLowerCase()} (${DAY_PART_PROFILES[dayPart].hours}): ${DAY_PART_PROFILES[dayPart].effect}. Время суток сменяется само по часам смены.`}
        >
          {formatSimClock(simClockSec)}
        </div>
      </div>

      {/* 3. Сценарии и погода */}

      <div className="relative shrink-0" ref={scenarioRef}>
        <button className={`ui-btn ${isScenarioOpen ? 'ui-btn-active' : ''}`} onClick={() => setIsScenarioOpen(v => !v)} title="Предзагруженные сценарии проверки">
          <ListChecks className="w-4 h-4" />
          <span>Сценарии</span>
          <ChevronDown className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} />
        </button>
        {isScenarioOpen && (
          <div className="ui-panel absolute top-full left-0 mt-2 w-[380px] p-1.5 z-50 max-h-[80vh] overflow-y-auto">
            {SCENARIOS.map((sc, i) => (
              <button
                key={sc.id}
                onClick={() => {
                  onRunScenario(sc.id);
                  setIsScenarioOpen(false);
                }}
                className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left cursor-pointer transition-colors hover:bg-[var(--surface-2)]"
              >
                <span className="mt-0.5" style={{ color: 'var(--text-3)' }}>{sc.icon}</span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold"><span className="num" style={{ color: 'var(--text-3)' }}>{i + 1}. </span>{sc.label}</span>
                  <span className="block text-[12px] leading-snug" style={{ color: 'var(--text-2)' }}>{sc.title}</span>
                  {sc.watch && <span className="block text-[11.5px] leading-snug mt-0.5" style={{ color: 'var(--text-3)' }}>Смотреть: {sc.watch}</span>}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Погода: меняет скорости и длительность работ, а не только картинку. Сверху — только значок */}
      <div className="relative shrink-0" ref={weatherRef}>
        <button
          className={`ui-btn ui-btn-icon ${isWeatherOpen ? 'ui-btn-active' : ''}`}
          onClick={() => setIsWeatherOpen(v => !v)}
          title={`Погода: ${weather.label} — ${weather.effect}`}
          aria-label={`Погода: ${weather.label}`}
          aria-expanded={isWeatherOpen}
        >
          <CloudSun className="w-4 h-4" style={{ color: weatherMode === 'CLEAR' ? undefined : 'var(--accent-text)' }} />
        </button>
        {isWeatherOpen && (
          <div className="ui-panel absolute top-full left-0 mt-2 w-[260px] p-1.5 z-50">
            {WEATHER_ORDER.map(m => (
              <button
                key={m}
                className="w-full flex items-start gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-[var(--surface-2)]"
                style={m === weatherMode ? { background: 'var(--accent-soft)' } : undefined}
                onClick={() => { onWeatherChange(m); setIsWeatherOpen(false); }}
              >
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold">{WEATHER_PROFILES[m].label}</span>
                  <span className="block text-[11.5px] leading-snug" style={{ color: 'var(--text-3)' }}>{WEATHER_PROFILES[m].effect}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>



      <div className="flex-1" />

      {/* 4. Состояние смены */}
      <div className="hidden min-[1400px]:flex items-center gap-3 shrink-0 text-[12px]" style={{ color: 'var(--text-3)' }}>
        <div className="flex items-baseline gap-1.5" title="Вызовы, по которым бригада в пути или работает на борту">
          <span>в работе</span>
          <span className="num text-[15px] font-semibold" style={{ color: 'var(--text)' }}>{active}</span>
        </div>
        <div className="flex items-baseline gap-1.5" title="Вызовы, ожидающие свободного специалиста">
          <span>в очереди</span>
          <span className="num text-[15px] font-semibold" style={{ color: queued > 0 ? 'var(--warn)' : 'var(--text)' }}>{queued}</span>
        </div>
        {mccPending > 0 && (
          <div className="flex items-baseline gap-1.5" title="Осмотр закончен, деталь нескоро: предложено отложить по MEL, решает начальник смены. Без решения дефект устраняют">
            <span>решение MCC</span>
            <span className="num text-[15px] font-semibold" style={{ color: 'var(--warn)' }}>{mccPending}</span>
          </div>
        )}
        {held > 0 && (
          <div className="flex items-baseline gap-1.5" title="Вызовы в зоне ЧС: ждут отбоя, норматив не идёт">
            <span>пауза ЧС</span>
            <span className="num text-[15px] font-semibold" style={{ color: 'var(--danger)' }}>{held}</span>
          </div>
        )}
        <div className="flex items-baseline gap-1.5" title={`Доля вызовов, на которые бригада прибывает не позднее норматива (${getRegulation().slaMinutes} мин)`}>
          <span>успеваем за {getRegulation().slaMinutes} мин</span>
          <span className="num text-[15px] font-semibold" style={{ color: within == null ? 'var(--text-3)' : within === 100 ? 'var(--ok)' : 'var(--warn)' }}>
            {within == null ? '—' : `${within}%`}
          </span>
        </div>
      </div>

      <div className="w-px h-6 shrink-0" style={{ background: 'var(--border)' }} />

      {/* 5. Телефон инженера, вход на сервер и всё остальное — в меню */}
      <div className="flex items-center gap-2 shrink-0">
        {server && (
          server.user ? (
            <div className="relative" ref={shiftRef}>
            <button
              className={`ui-btn ${isShiftOpen ? 'ui-btn-active' : ''}`}
              onClick={() => setIsShiftOpen(v => !v)}
              aria-expanded={isShiftOpen}
              title={server.notHost
                ? 'Смена уже ведётся в другой диспетчерской: вызовы отсюда на телефоны не уходят'
                : 'Смена на сервере: код, кто за пультом, выход'}
            >
              <span
                className="inline-block w-2 h-2 rounded-full"
                style={{ background: server.notHost ? 'var(--warn)' : server.status === 'open' ? 'var(--ok)' : 'var(--text-3)' }}
              />
              <span className="hidden min-[1280px]:inline">{server.room ? <>Смена <span className="num font-semibold">{server.room}</span></> : server.openStand ? 'Смена на сервере' : server.user}{server.notHost ? ' · ведёт другая' : server.status === 'open' ? '' : ' · нет связи'}{(() => { const n = (server.desks ?? []).reduce((s, d) => s + d.count, 0); return n > 1 ? <span> · за пультом {n}</span> : null; })()}</span>
            </button>
            {isShiftOpen && (
              <div className="ui-panel absolute top-full right-0 mt-2 w-[290px] p-3 z-50 space-y-2.5 text-[13px]">
                <div className="flex items-baseline justify-between">
                  <span className="ui-label">Смена</span>
                  {server.room && <span className="num text-[18px] font-bold tracking-wider">{server.room}</span>}
                </div>
                {shiftPin && (
                  <div className="flex items-baseline justify-between">
                    <span className="ui-label">PIN смены</span>
                    <button type="button" className="num text-[18px] font-bold tracking-wider" onClick={() => setPinShown(v => !v)} title={pinShown ? 'Скрыть' : 'Показать PIN: диспетчеры подключаются по коду и PIN'}>
                      {pinShown ? shiftPin : '•'.repeat(shiftPin.length)}
                    </button>
                  </div>
                )}
                {(server.desks ?? []).length > 0 && (
                  <div className="space-y-1">
                    <div className="ui-label">За пультом</div>
                    {(server.desks ?? []).map(d => (
                      <div key={`${d.role}:${d.login}`} className="flex items-center justify-between">
                        <span>{d.login}{d.login === server.user ? ' (вы)' : ''}{d.devices?.length ? <span className="num" style={{ color: 'var(--text-3)' }}> · {d.devices.map(x => `#${x}`).join(', ')}</span> : null}</span>
                        <span style={{ color: 'var(--text-3)' }}>{d.role === 'SHIFT_LEAD' ? 'начальник' : 'диспетчер'}{d.count > 1 ? ` ×${d.count}` : ''}</span>
                      </div>
                    ))}
                  </div>
                )}
                {server.device && (
                  <div className="flex items-center justify-between text-[12px]" title="Отпечаток устройства: с ним в журнал пишется каждая команда отсюда">
                    <span style={{ color: 'var(--text-3)' }}>Это устройство</span>
                    <span><span className="num font-semibold">#{server.device}</span>{server.deviceName ? <span style={{ color: 'var(--text-3)' }}> · {server.deviceName}</span> : null}</span>
                  </div>
                )}
                <button className="ui-btn w-full justify-center" onClick={() => { setIsShiftOpen(false); server.onLogout(); }}>
                  {server.openStand ? 'Работать без сервера' : 'Выйти'}
                </button>
                {!server.openStand && <div className="text-[11.5px] text-center" style={{ color: 'var(--text-3)' }}>Смена после выхода продолжается. Закрыть её — «Ещё» → «Завершить смену».</div>}
              </div>
            )}
            </div>
          ) : (
            <button className="ui-btn flex items-center gap-1.5" onClick={server.onLoginClick} title={server.roomError || 'Войти в смену lineops на сервере'}>
              <Cloud className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>{server.roomError ? 'Мест нет' : 'Смена lineops'}</span>
            </button>
          )
        )}
        {operatorProfile ? (
          <button
            className="ui-btn flex items-center gap-1.5"
            onClick={onOpenOperatorModal}
            title={`Дежурный: ${operatorProfile.fullName} (${operatorProfile.role === 'SHIFT_LEAD' ? 'Начальник смены' : 'Диспетчер'}, таб. ${operatorProfile.tabNo}). Нажмите для смены оператора.`}
          >
            <UserCheck className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span className="hidden min-[1180px]:inline font-medium text-[12.5px] truncate max-w-[130px]">
              {operatorProfile.shortName}
            </span>
            <span className="num text-[11px] opacity-75 hidden min-[1400px]:inline">
              №{operatorProfile.tabNo}
            </span>
          </button>
        ) : onOpenOperatorModal ? (
          <button
            className="ui-btn flex items-center gap-1.5"
            onClick={onOpenOperatorModal}
            style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
            title="Заступить на смену: указать ФИО и табельный номер"
          >
            <UserCheck className="w-4 h-4" />
            <span className="text-[12.5px] hidden min-[1180px]:inline">Заступить</span>
          </button>
        ) : null}
        {onToggleChat && (
          <button
            className={`ui-btn relative ${isChatOpen ? 'ui-btn-active' : ''}`}
            onClick={onToggleChat}
            title="LineTime: мессенджер смены и экипажей"
          >
            <MessageSquare className="w-4 h-4" />
            <span className="hidden min-[1280px]:inline">LineTime</span>
            {unreadChatCount > 0 && (
              <span className="num absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold text-white flex items-center justify-center" style={{ background: 'var(--accent)' }}>
                {unreadChatCount}
              </span>
            )}
          </button>
        )}

        <div className="relative" ref={moreRef}>
          <button
            className={`ui-btn ${isMoreOpen ? 'ui-btn-active' : ''}`}
            onClick={() => setIsMoreOpen(v => !v)}
            title="Отчёты, состав смены, роль, тема"
            aria-expanded={isMoreOpen}
          >
            <Menu className="w-4 h-4" />
            <span>Ещё</span>
            {role !== 'DISPATCHER' && <span className="hidden min-[1720px]:block"><span className="ui-tag">{ROLE_LABEL[role]}</span></span>}
          </button>
          {isMoreOpen && (
            <div className="ui-panel absolute top-full right-0 mt-2 w-[300px] p-1.5 z-50">
              {onSetDispatchMode && (
                <div className="px-2.5 pt-1.5 pb-2" title="Автомат: система сама отправляет бригаду. Полуавтомат: система предлагает варианты, бригаду одобряет или собирает диспетчер">
                  <div className="ui-label mb-1.5">Режим работы</div>
                  <div className="ui-seg w-full" role="radiogroup" aria-label="Режим работы">
                    <button type="button" className="flex-1" data-active={dispatchMode === 'AUTO'} role="radio" aria-checked={dispatchMode === 'AUTO'} onClick={() => onSetDispatchMode('AUTO')}>Автомат</button>
                    <button type="button" className="flex-1" data-active={dispatchMode === 'SEMI'} role="radio" aria-checked={dispatchMode === 'SEMI'} onClick={() => onSetDispatchMode('SEMI')}>Полуавтомат</button>
                  </div>
                </div>
              )}
              {onSetDispatchMode && <div className="my-1 h-px" style={{ background: 'var(--border)' }} />}
              <button className={menuItem} onClick={() => { onOpenLocationBuilder(); setIsMoreOpen(false); }} title="Конструктор схемы аэродрома: за основу берётся текущая карта">
                <PencilRuler className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <span className="flex-1">Редактор аэродрома</span>
              </button>
              <button
                className={menuItem}
                onClick={() => { onTogglePhone(); setIsMoreOpen(false); }}
                title="Телефон инженера: уведомление о вызове, маршрут, подтверждение выезда"
              >
                <Smartphone className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <span className="flex-1">Телефон инженера</span>
                {pendingNotifications > 0 && (
                  <span className="num px-1.5 py-0.5 rounded-full text-[10px] font-bold text-white" style={{ background: 'var(--danger)' }}>
                    {pendingNotifications}
                  </span>
                )}
              </button>
              <button
                className={menuItem}
                onClick={() => { onOpenShiftConfig(); setIsMoreOpen(false); }}
                disabled={!can(role, 'CONFIGURE_SHIFT')}
                title={deniedReason(role, 'CONFIGURE_SHIFT') || 'Сколько сотрудников в смене и машин в автопарках (S)'}
              >
                <Users className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <span className="flex-1">Состав смены</span>
                <span className="num" style={{ color: 'var(--text-3)' }}>{workerCount} чел.</span>
              </button>
              {onOpenOperatorModal && (
                <button
                  className={menuItem}
                  onClick={() => { onOpenOperatorModal(); setIsMoreOpen(false); }}
                  title="ФИО, табельный номер и рабочее место оператора устройства"
                >
                  <UserCheck className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                  <span className="flex-1">Оператор устройства</span>
                  {operatorProfile ? (
                    <span className="num text-[11px]" style={{ color: 'var(--accent)' }}>{operatorProfile.shortName}</span>
                  ) : (
                    <span className="text-[11px]" style={{ color: 'var(--warn)' }}>не указан</span>
                  )}
                </button>
              )}
              <button
                className={menuItem}
                onClick={() => { onOpenRegulation(); setIsMoreOpen(false); }}
                disabled={!can(role, 'CONFIGURE_SHIFT')}
                title={deniedReason(role, 'CONFIGURE_SHIFT') || 'Регламент и константы: норматив прибытия, AOG или норматив, ожидание ответа, правила назначения, слагаемые времени прибытия'}
              >
                <Clock className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <span className="flex-1">Параметры смены</span>
                <span className="num" style={{ color: 'var(--text-3)' }}>{getRegulation().slaMinutes} мин · {getRegulation().priorityMode === 'AOG_FIRST' ? 'AOG' : 'норм.'}</span>
              </button>
              <button
                className={menuItem}
                onClick={() => { onOpenIntegration(); setIsMoreOpen(false); }}
                title="Интеграции с внешними системами: OpenAPI, REST /api/v1, вебхуки, API-ключи"
              >
                <Link2 className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <span className="flex-1">Интеграции и API</span>
              </button>
              {onOpenTechLog && (
                <button className={menuItem} onClick={() => { onOpenTechLog(); setIsMoreOpen(false); }} title="Записи по каждому вызову: дефект по ATA, бригада, прибытие, работы и допуск к эксплуатации (CRS)">
                  <NotebookText className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                  <span className="flex-1">Журнал ТО</span>
                </button>
              )}
              {onOpenTimeline && (
                <button className={menuItem} onClick={() => { onOpenTimeline(); setIsMoreOpen(false); }} title="Диаграмма Ганта: ожидание, путь бригады и работы на борту по каждой заявке">
                  <GanttChart className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                  <span className="flex-1">График заявок</span>
                </button>
              )}
              <button className={menuItem} onClick={() => { onOpenAnalytics(); setIsMoreOpen(false); }} title="Контрольные тесты, сравнение стратегий, экономика (A)">
                <BarChart3 className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <span className="flex-1">Проверка алгоритма</span>
              </button>
              <button className={menuItem} onClick={() => { window.dispatchEvent(new Event('lineops:pitch')); setIsMoreOpen(false); }} title="10 слайдов проекта прямо в приложении (P)">
                <Presentation className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <span className="flex-1">Презентация</span>
                <span className="num" style={{ color: 'var(--text-3)' }}>P</span>
              </button>
              {server?.onOpenArchive && (
                <button className={menuItem} onClick={() => { server.onOpenArchive!(); setIsMoreOpen(false); }} title="Закрытые смены целиком: итоги, вызовы, все события; выгрузка и продолжение">
                  <History className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                  <span className="flex-1">Архив смен</span>
                </button>
              )}
              {server?.onJoin && (
                <form
                  className="mx-2.5 my-1.5 p-2.5 rounded-lg space-y-1.5"
                  style={{ background: 'var(--surface-2)' }}
                  onSubmit={async e => {
                    e.preventDefault();
                    setJoinBusy(true); setJoinError(null);
                    const err = await server.onJoin!(joinCode);
                    setJoinBusy(false);
                    if (err) setJoinError(err); else { setJoinCode(''); setIsMoreOpen(false); }
                  }}
                >
                  <div className="ui-label">Присоединиться к смене</div>
                  <div className="flex gap-2">
                    <input className="ui-input num uppercase" maxLength={8} placeholder="ДЕМО" value={joinCode} onChange={e => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9А-ЯЁ]/g, ''))} aria-label="Код смены" />
                    <button type="submit" className="ui-btn ui-btn-sm shrink-0" disabled={joinBusy || joinCode.length < 4}>{joinBusy ? '…' : 'Войти'}</button>
                  </div>
                  {joinError && <div className="text-[12px]" style={{ color: 'var(--danger)' }}>{joinError}</div>}
                  <div className="text-[11.5px] leading-snug" style={{ color: 'var(--text-3)' }}>Вызовы, назначения и схема у всех за пультом общие.</div>
                </form>
              )}
              {server?.room && (
                <>
                  <button className={menuItem} onClick={() => setLeadQrOpen(v => !v)} aria-expanded={leadQrOpen}>
                    <Send className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                    <span className="flex-1">Бот начальника смены</span>
                    <span className="num" style={{ color: 'var(--text-3)' }}>QR</span>
                  </button>
                  {leadQrOpen && (
                    <div className="mx-2.5 my-1.5 p-2.5 rounded-lg flex gap-3 items-center" style={{ background: 'var(--surface-2)' }}>
                      <QrCode value={botLink(leadStart(server.room))} size={104} title="Бот начальника смены" />
                      <div className="text-[12px] leading-snug" style={{ color: 'var(--text-2)' }}>
                        Отсканируйте — @{TELEGRAM_BOT} откроется пультом начальника смены <span className="num font-semibold">{server.room}</span>: сводка, вызовы, AOG, новый вызов.
                      </div>
                    </div>
                  )}
                </>
              )}
              <button className={menuItem} onClick={onToggleAircraft} role="switch" aria-checked={showAircraft}>
                <Plane className="w-4 h-4" style={{ color: showAircraft ? 'var(--accent)' : 'var(--text-3)' }} />
                <span className="flex-1">Самолёты на карте</span>
                <span className="num text-[11px]" style={{ color: 'var(--text-3)' }}>{showAircraft ? 'вкл' : 'выкл'}</span>
              </button>
              <button className={menuItem} onClick={onToggleHeat} role="switch" aria-checked={showHeat} title="Где вызовы вероятнее всего: размер бортов, плотность стоянок, близость к полосе. По этой карте расставляются люди">
                <Flame className="w-4 h-4" style={{ color: showHeat ? 'var(--accent)' : 'var(--text-3)' }} />
                <span className="flex-1">Тепловая карта стоянок</span>
                <span className="num text-[11px]" style={{ color: 'var(--text-3)' }}>{showHeat ? 'вкл' : 'выкл'}</span>
              </button>

              {server?.onEndShift && (
                confirmEnd ? (
                  <div className="mx-2.5 my-1.5 p-2.5 rounded-lg space-y-2" style={{ background: 'var(--surface-2)' }}>
                    <div className="text-[12px] leading-snug" style={{ color: 'var(--text-2)' }}>
                      Смена <span className="num font-semibold">{server.room}</span> закроется: всем в боте придут итоги, их ID перестанут действовать. Начнётся новая смена с новыми QR.
                    </div>
                    <div className="flex gap-2">
                      <button className="ui-btn ui-btn-sm ui-btn-danger flex-1" onClick={() => { server.onEndShift?.(); setIsMoreOpen(false); }}>Завершить</button>
                      <button className="ui-btn ui-btn-sm flex-1" onClick={() => setConfirmEnd(false)}>Отмена</button>
                    </div>
                  </div>
                ) : (
                  <button className={menuItem} onClick={() => setConfirmEnd(true)}>
                    <Power className="w-4 h-4" style={{ color: 'var(--danger)' }} />
                    <span className="flex-1">Завершить смену</span>
                    <span className="num" style={{ color: 'var(--text-3)' }}>{server.room}</span>
                  </button>
                )
              )}

              <div className="my-1.5 h-px" style={{ background: 'var(--border)' }} />
              <div className="ui-label px-2.5 pt-1 pb-1 text-[13px]">
                Роль в смене
              </div>
              {(Object.keys(ROLE_LABEL) as Role[]).map(r => (
                <button
                  key={r}
                  className={menuItem}
                  onClick={() => onRoleChange(r)}
                  title={r === 'SHIFT_LEAD'
                    ? 'Кабинет: мониторинг, разбор решений, каталог и смены'
                    : 'Пульт: карта, новые вызовы и назначения'}
                >
                  <Check className="w-4 h-4" style={{ color: 'var(--accent-text)', visibility: role === r ? 'visible' : 'hidden' }} />
                  <span className="flex-1 text-[14.5px]">{ROLE_LABEL[r]}</span>
                  <span className="text-[13px]" style={{ color: 'var(--text-3)' }}>{r === 'SHIFT_LEAD' ? 'кабинет' : 'пульт'}</span>
                </button>
              ))}
              <div className="my-1.5 h-px" style={{ background: 'var(--border)' }} />
              {onOpenContest && (
                <button
                  className={menuItem}
                  onClick={() => { onOpenContest(); setIsMoreOpen(false); }}
                  title="О конкурсе «Инженеры транспорта», авторах, благодарности и ссылки на материалы"
                >
                  <Trophy className="w-4 h-4 text-sky-400" />
                  <span className="flex-1 font-medium">Конкурс</span>
                  <span className="ui-tag text-[10.5px]">2026</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

export default Header;
