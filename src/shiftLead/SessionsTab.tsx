/**
 * Кабинет начальника смены / Учёт сессий и устройств:
 * 1. Мониторинг всех активных диспетчерских пультов, терминалов инженеров и внешних API-шлюзов.
 * 2. Учёт физических устройств и цифровых отпечатков оборудования.
 * 3. Журнал безопасности и авторизаций (входы, сбои, отзывы).
 * 4. Принудительное завершение подозрительных или оставленных сессий в один клик.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Globe,
  HardDrive,
  Laptop,
  MonitorSmartphone,
  Radio,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Smartphone,
  Tablet,
  Terminal,
  Trash2,
  Users,
  Wifi,
  WifiOff,
  X
} from 'lucide-react';
import { apiFetch, type Session } from '../services/serverLink';
import { Inset, Panel } from './ui';

export interface ActiveSession {
  sid: string;
  role: 'SHIFT_LEAD' | 'DISPATCHER' | 'ENGINEER' | 'API_SERVICE' | string;
  login: string;
  workerId?: string | null;
  workerName?: string | null;
  room?: string | null;
  dev?: string | null;
  devName?: string | null;
  deviceKind: 'DESKTOP' | 'MOBILE' | 'TABLET' | 'API' | string;
  ip: string;
  userAgent?: string;
  status: 'ONLINE' | 'IDLE' | 'REVOKED';
  isOnline: boolean;
  isCurrent?: boolean;
  createdAt: number;
  lastSeenAt: number;
  activeSockets: number;
  apiCalls: number;
}

export interface TrackedDevice {
  dev: string;
  devName: string;
  kind: 'DESKTOP' | 'MOBILE' | 'TABLET' | 'API' | string;
  isOnline: boolean;
  firstSeenAt: number;
  lastSeenAt: number;
  lastLogin: string;
  lastIp: string;
  userAgent?: string;
  sessionsCount: number;
}

export interface AuditEvent {
  id: number;
  ts: number;
  actor: string;
  type: string;
  ip?: string;
  role?: string;
  device?: string;
}

export interface SessionsSummary {
  totalSessions: number;
  onlineSessions: number;
  activeDesks: number;
  activeEngineers: number;
  activeApiClients: number;
  devicesCount: number;
}

interface SessionsPayload {
  summary: SessionsSummary;
  sessions: ActiveSession[];
  devices: TrackedDevice[];
  auditEvents?: AuditEvent[];
}

type ViewMode = 'SESSIONS' | 'DEVICES' | 'AUDIT';
type RoleFilter = 'ALL' | 'SHIFT_LEAD' | 'DISPATCHER' | 'ENGINEER' | 'API_SERVICE';

function timeAgo(ms: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 15) return 'только что';
  if (diffSec < 60) return `${diffSec} с назад`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min} мин назад`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} ч назад`;
  return `${Math.floor(hr / 24)} дн назад`;
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  return d.toTimeString().slice(0, 8);
}

const ROLE_LABELS: Record<string, { label: string; tagClass: string }> = {
  SHIFT_LEAD: { label: 'Начальник смены', tagClass: 'ui-tag-accent' },
  DISPATCHER: { label: 'Диспетчер', tagClass: 'ui-tag' },
  ENGINEER: { label: 'Инженер ОТО', tagClass: 'ui-tag-ok' },
  API_SERVICE: { label: 'API-сервис', tagClass: 'ui-tag-warn' }
};

export const SessionsTab: React.FC<{ session: Session }> = ({ session }) => {
  const [data, setData] = useState<SessionsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(() => {
    try {
      const saved = localStorage.getItem('lineops_sessions_poll');
      return saved !== null ? saved === 'true' : true;
    } catch {
      return true;
    }
  });

  const toggleAutoRefresh = () => {
    setAutoRefresh(v => {
      const next = !v;
      try {
        localStorage.setItem('lineops_sessions_poll', String(next));
      } catch {}
      return next;
    });
  };

  const [viewMode, setViewMode] = useState<ViewMode>('SESSIONS');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyOnline, setOnlyOnline] = useState(false);

  // Подтверждение отзыва
  const [targetToRevoke, setTargetToRevoke] = useState<{ sid?: string; dev?: string; label: string; isSelf?: boolean } | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadSessions = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    try {
      const res = await apiFetch('api/sessions', undefined, {
        headers: { authorization: `Bearer ${session.token}` },
        cache: 'no-store'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as SessionsPayload;
      setData(payload);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Не удалось загрузить данные сессий');
    } finally {
      if (!isSilent) setLoading(false);
    }
  }, [session.token]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      void loadSessions(true);
    }, 5000);
    return () => clearInterval(timer);
  }, [autoRefresh, loadSessions]);

  const handleCopy = (text: string, id: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleRevokeConfirm = async () => {
    if (!targetToRevoke) return;
    setRevoking(true);
    try {
      const res = await apiFetch('api/sessions/revoke', undefined, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ sid: targetToRevoke.sid, dev: targetToRevoke.dev })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTargetToRevoke(null);
      await loadSessions(false);
    } catch (err: any) {
      setError(err?.message || 'Ошибка при отзыве сессии');
    } finally {
      setRevoking(false);
    }
  };

  const filteredSessions = useMemo(() => {
    if (!data?.sessions) return [];
    return data.sessions.filter(s => {
      if (onlyOnline && !s.isOnline) return false;
      if (roleFilter !== 'ALL' && s.role !== roleFilter) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        s.login?.toLowerCase().includes(q) ||
        s.workerName?.toLowerCase().includes(q) ||
        s.workerId?.toLowerCase().includes(q) ||
        s.ip?.toLowerCase().includes(q) ||
        s.dev?.toLowerCase().includes(q) ||
        s.devName?.toLowerCase().includes(q) ||
        s.sid?.toLowerCase().includes(q)
      );
    });
  }, [data?.sessions, onlyOnline, roleFilter, searchQuery]);

  const filteredDevices = useMemo(() => {
    if (!data?.devices) return [];
    return data.devices.filter(d => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return (
        d.dev.toLowerCase().includes(q) ||
        d.devName?.toLowerCase().includes(q) ||
        d.lastLogin?.toLowerCase().includes(q) ||
        d.lastIp?.toLowerCase().includes(q)
      );
    });
  }, [data?.devices, searchQuery]);

  const summary = data?.summary ?? {
    totalSessions: 0,
    onlineSessions: 0,
    activeDesks: 0,
    activeEngineers: 0,
    activeApiClients: 0,
    devicesCount: 0
  };

  const getDeviceIcon = (kind: string) => {
    switch (kind) {
      case 'MOBILE':
        return <Smartphone className="w-4 h-4" style={{ color: 'var(--text-3)' }} />;
      case 'TABLET':
        return <Tablet className="w-4 h-4" style={{ color: 'var(--text-3)' }} />;
      case 'API':
        return <Terminal className="w-4 h-4" style={{ color: 'var(--text-3)' }} />;
      default:
        return <Laptop className="w-4 h-4" style={{ color: 'var(--text-3)' }} />;
    }
  };

  return (
    <div className="space-y-3 pb-8">
      {/* ── Верхний статус-бар и KPI метрики ──────────────────────────── */}
      <Panel
        title="Учёт рабочих мест и сессий"
        icon={<MonitorSmartphone className="w-4 h-4" />}
        right={
          <div className="flex items-center gap-2">
            <button
              className={`ui-btn ui-btn-sm ${autoRefresh ? 'ui-btn-primary' : ''}`}
              onClick={toggleAutoRefresh}
              title="Периодический опрос сервера каждые 5 секунд"
            >
              <Radio className={`w-3.5 h-3.5 ${autoRefresh ? 'animate-pulse' : ''}`} />
              <span>{autoRefresh ? 'Опрос вкл (5с)' : 'Опрос выкл'}</span>
            </button>
            <button
              className="ui-btn ui-btn-sm"
              onClick={() => void loadSessions()}
              disabled={loading}
              title="Обновить вручную"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Обновить</span>
            </button>
          </div>
        }
      >
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 pt-1">
          <div className="ui-panel p-3 border" style={{ background: 'var(--surface-2)' }}>
            <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              <span>Активные сессии</span>
              <Activity className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="num text-[22px] font-bold" style={{ color: 'var(--text)' }}>{summary.onlineSessions}</span>
              <span className="text-[12px] num" style={{ color: 'var(--text-3)' }}>/ {summary.totalSessions} всего</span>
            </div>
          </div>

          <div className="ui-panel p-3 border" style={{ background: 'var(--surface-2)' }}>
            <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              <span>Пульты диспетчерской</span>
              <Laptop className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="num text-[22px] font-bold" style={{ color: 'var(--text)' }}>{summary.activeDesks}</span>
              <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>в сети</span>
            </div>
          </div>

          <div className="ui-panel p-3 border" style={{ background: 'var(--surface-2)' }}>
            <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              <span>Терминалы инженеров</span>
              <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="num text-[22px] font-bold" style={{ color: 'var(--text)' }}>{summary.activeEngineers}</span>
              <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>перрон</span>
            </div>
          </div>

          <div className="ui-panel p-3 border" style={{ background: 'var(--surface-2)' }}>
            <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              <span>Уникальные устройства</span>
              <HardDrive className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="num text-[22px] font-bold" style={{ color: 'var(--text)' }}>{summary.devicesCount}</span>
              <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>отпечатков</span>
            </div>
          </div>

          <div className="ui-panel p-3 border" style={{ background: 'var(--surface-2)' }}>
            <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              <span>API-шлюзы</span>
              <Terminal className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} />
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="num text-[22px] font-bold" style={{ color: 'var(--text)' }}>{summary.activeApiClients}</span>
              <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>интеграции</span>
            </div>
          </div>
        </div>

        {error && (
          <div className="mt-2 text-[12.5px] p-2.5 rounded border" style={{ background: 'var(--danger-soft)', borderColor: 'var(--danger)', color: 'var(--danger)' }}>
            {error}
          </div>
        )}
      </Panel>

      {/* ── Переключатель разделов и фильтры ──────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="ui-seg shrink-0" role="tablist">
          <button
            data-active={viewMode === 'SESSIONS'}
            onClick={() => setViewMode('SESSIONS')}
            className="flex items-center gap-1.5"
          >
            <Users className="w-3.5 h-3.5" />
            <span>Сессии</span>
            <span className="ui-tag num ml-1" style={{ height: 18, padding: '0 4px' }}>{data?.sessions.length ?? 0}</span>
          </button>
          <button
            data-active={viewMode === 'DEVICES'}
            onClick={() => setViewMode('DEVICES')}
            className="flex items-center gap-1.5"
          >
            <HardDrive className="w-3.5 h-3.5" />
            <span>Оборудование</span>
            <span className="ui-tag num ml-1" style={{ height: 18, padding: '0 4px' }}>{data?.devices.length ?? 0}</span>
          </button>
          <button
            data-active={viewMode === 'AUDIT'}
            onClick={() => setViewMode('AUDIT')}
            className="flex items-center gap-1.5"
          >
            <Shield className="w-3.5 h-3.5" />
            <span>Журнал подключений</span>
            <span className="ui-tag num ml-1" style={{ height: 18, padding: '0 4px' }}>{data?.auditEvents?.length ?? 0}</span>
          </button>
        </div>

        <div className="flex items-center gap-2 flex-1 max-w-md min-w-[240px]">
          <div className="relative w-full">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
            <input
              type="text"
              placeholder="Поиск по логину, ФИО, IP, коду устройства…"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="ui-input w-full pl-8 text-[12.5px]"
              style={{ height: 32 }}
            />
            {searchQuery && (
              <button
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-white"
                onClick={() => setSearchQuery('')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── Фильтры ролей для вкладки сессий ─────────────────────────── */}
      {viewMode === 'SESSIONS' && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>Роль:</span>
          {(['ALL', 'SHIFT_LEAD', 'DISPATCHER', 'ENGINEER', 'API_SERVICE'] as RoleFilter[]).map(r => (
            <button
              key={r}
              className={`ui-btn ui-btn-sm ${roleFilter === r ? 'ui-btn-primary' : ''}`}
              onClick={() => setRoleFilter(r)}
            >
              {r === 'ALL' ? 'Все' : ROLE_LABELS[r]?.label || r}
            </button>
          ))}
          <div className="w-px h-4 mx-1" style={{ background: 'var(--border)' }} />
          <label className="flex items-center gap-1.5 text-[12px] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyOnline}
              onChange={e => setOnlyOnline(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>Только активные (online)</span>
          </label>
        </div>
      )}

      {/* ── РЕЖИМ 1: ТАБЛИЦА СЕССИЙ ───────────────────────────────────── */}
      {viewMode === 'SESSIONS' && (
        <Panel
          title="Реестр авторизованных сессий"
          count={filteredSessions.length}
          right={<span className="text-[12px]" style={{ color: 'var(--text-3)' }}>Авторизация: JWT + отпечаток оборудования</span>}
        >
          {filteredSessions.length === 0 ? (
            <div className="py-8 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
              Сессий по заданным критериям не найдено
            </div>
          ) : (
            <div className="overflow-x-auto -mx-3.5">
              <table className="w-full text-left text-[12.5px] border-collapse min-w-[850px]">
                <thead>
                  <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-3)' }}>
                    <th className="py-2 px-3.5 font-medium">Пользователь</th>
                    <th className="py-2 px-3 font-medium">Роль</th>
                    <th className="py-2 px-3 font-medium">Оборудование / Браузер</th>
                    <th className="py-2 px-3 font-medium">IP / Сеть</th>
                    <th className="py-2 px-3 font-medium">Смена</th>
                    <th className="py-2 px-3 font-medium">Активность</th>
                    <th className="py-2 px-3 font-medium">Статус</th>
                    <th className="py-2 px-3.5 font-medium text-right">Действие</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {filteredSessions.map(s => {
                    const roleMeta = ROLE_LABELS[s.role] || { label: s.role, tagClass: 'ui-tag' };
                    return (
                      <tr
                        key={s.sid}
                        className="hover:bg-white/[0.02] transition-colors"
                        style={s.isCurrent ? { background: 'rgba(56, 189, 248, 0.04)' } : undefined}
                      >
                        {/* Пользователь */}
                        <td className="py-2.5 px-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-[13px]">{s.login}</span>
                            {s.isCurrent && (
                              <span className="ui-tag ui-tag-accent text-[10.5px]" style={{ height: 18, padding: '0 5px' }}>
                                Вы
                              </span>
                            )}
                          </div>
                          {s.workerName && (
                            <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                              {s.workerName} {s.workerId ? `(${s.workerId})` : ''}
                            </div>
                          )}
                          <div className="text-[11px] num font-mono mt-0.5" style={{ color: 'var(--text-3)' }}>
                            sid: {s.sid.slice(0, 8)}…
                          </div>
                        </td>

                        {/* Роль */}
                        <td className="py-2.5 px-3">
                          <span className={`ui-tag ${roleMeta.tagClass} text-[11px]`}>
                            {roleMeta.label}
                          </span>
                        </td>

                        {/* Оборудование */}
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2">
                            {getDeviceIcon(s.deviceKind)}
                            <div>
                              <div className="font-medium text-[12px]">{s.devName || 'Неизвестное устройство'}</div>
                              {s.dev && (
                                <div className="text-[11px] font-mono flex items-center gap-1" style={{ color: 'var(--text-3)' }}>
                                  <span>#{s.dev}</span>
                                  <button
                                    onClick={() => handleCopy(s.dev!, `dev-${s.sid}`)}
                                    className="hover:text-white"
                                    title="Скопировать отпечаток"
                                  >
                                    {copiedId === `dev-${s.sid}` ? <Check className="w-2.5 h-2.5 text-emerald-400" /> : <Copy className="w-2.5 h-2.5" />}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Сеть */}
                        <td className="py-2.5 px-3">
                          <div className="num font-mono text-[12px]">{s.ip}</div>
                          <div className="text-[11px] flex items-center gap-1 mt-0.5" style={{ color: 'var(--text-3)' }}>
                            {s.activeSockets > 0 ? (
                              <>
                                <Wifi className="w-2.5 h-2.5 text-emerald-400" />
                                <span>WebSocket ({s.activeSockets})</span>
                              </>
                            ) : (
                              <>
                                <Globe className="w-2.5 h-2.5 text-slate-400" />
                                <span>REST API</span>
                              </>
                            )}
                          </div>
                        </td>

                        {/* Смена */}
                        <td className="py-2.5 px-3">
                          <span className="ui-tag num text-[11.5px] uppercase font-bold">
                            {s.room || '—'}
                          </span>
                        </td>

                        {/* Активность */}
                        <td className="py-2.5 px-3">
                          <div className="text-[12px] flex items-center gap-1">
                            <Clock className="w-3 h-3 text-slate-400" />
                            <span>{timeAgo(s.lastSeenAt)}</span>
                          </div>
                          <div className="text-[11px] num" style={{ color: 'var(--text-3)' }}>
                            Вход: {formatClock(s.createdAt)} · {s.apiCalls} зап.
                          </div>
                        </td>

                        {/* Статус */}
                        <td className="py-2.5 px-3">
                          {s.status === 'REVOKED' ? (
                            <span className="ui-tag ui-tag-danger text-[11px] flex items-center gap-1 w-fit">
                              <WifiOff className="w-3 h-3" />
                              <span>Отозвана</span>
                            </span>
                          ) : s.isOnline ? (
                            <span className="ui-tag ui-tag-ok text-[11px] flex items-center gap-1 w-fit">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                              <span>В сети</span>
                            </span>
                          ) : (
                            <span className="ui-tag text-[11px] flex items-center gap-1 w-fit" style={{ color: 'var(--text-3)' }}>
                              <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
                              <span>Ожидание</span>
                            </span>
                          )}
                        </td>

                        {/* Действие */}
                        <td className="py-2.5 px-3.5 text-right">
                          {s.status === 'REVOKED' ? (
                            <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>Завершена</span>
                          ) : (
                            <button
                              className="ui-btn ui-btn-sm"
                              onClick={() => setTargetToRevoke({
                                sid: s.sid,
                                label: `сессию ${s.login} (${s.devName || s.dev || s.ip})`,
                                isSelf: s.isCurrent
                              })}
                              title="Принудительно завершить сессию и отозвать авторизацию"
                              style={{ color: 'var(--danger)', borderColor: 'rgba(239, 68, 68, 0.2)' }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Завершить</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {/* ── РЕЖИМ 2: УЧЁТ ФИЗИЧЕСКИХ УСТРОЙСТВ ────────────────────────── */}
      {viewMode === 'DEVICES' && (
        <Panel
          title="Физические устройства и цифровые отпечатки"
          count={filteredDevices.length}
          right={<span className="text-[12px]" style={{ color: 'var(--text-3)' }}>Хэш SHA-256 клиентского UUID</span>}
        >
          {filteredDevices.length === 0 ? (
            <div className="py-8 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
              Устройств по заданному запросу не найдено
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
              {filteredDevices.map(d => (
                <div key={d.dev} className="ui-panel p-3.5 border flex flex-col justify-between" style={{ background: 'var(--surface-2)' }}>
                  <div>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        {getDeviceIcon(d.kind)}
                        <span className="font-semibold text-[13px]">{d.devName}</span>
                      </div>
                      <span className={`ui-tag ${d.isOnline ? 'ui-tag-ok' : ''} text-[11px]`}>
                        {d.isOnline ? 'Онлайн' : 'Офлайн'}
                      </span>
                    </div>

                    <div className="mt-2.5 space-y-1.5 text-[12px]">
                      <div className="flex items-center justify-between" style={{ color: 'var(--text-3)' }}>
                        <span>Отпечаток:</span>
                        <div className="flex items-center gap-1 font-mono text-[11.5px] text-white">
                          <span>#{d.dev}</span>
                          <button
                            onClick={() => handleCopy(d.dev, `d-${d.dev}`)}
                            className="hover:text-white"
                            title="Скопировать отпечаток"
                          >
                            {copiedId === `d-${d.dev}` ? <Check className="w-2.5 h-2.5 text-emerald-400" /> : <Copy className="w-2.5 h-2.5" />}
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center justify-between" style={{ color: 'var(--text-3)' }}>
                        <span>Последний вход:</span>
                        <span className="font-medium text-white">{d.lastLogin || '—'}</span>
                      </div>

                      <div className="flex items-center justify-between" style={{ color: 'var(--text-3)' }}>
                        <span>Последний IP:</span>
                        <span className="font-mono text-white">{d.lastIp || '127.0.0.1'}</span>
                      </div>

                      <div className="flex items-center justify-between" style={{ color: 'var(--text-3)' }}>
                        <span>Сессий с устройства:</span>
                        <span className="num font-semibold text-white">{d.sessionsCount}</span>
                      </div>

                      <div className="flex items-center justify-between" style={{ color: 'var(--text-3)' }}>
                        <span>Активность:</span>
                        <span>{timeAgo(d.lastSeenAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-3.5 pt-2.5 border-t flex justify-end" style={{ borderColor: 'var(--border)' }}>
                    <button
                      className="ui-btn ui-btn-sm w-full justify-center"
                      onClick={() => setTargetToRevoke({
                        dev: d.dev,
                        label: `все сессии устройства #${d.dev} (${d.devName})`
                      })}
                      style={{ color: 'var(--danger)', borderColor: 'rgba(239, 68, 68, 0.2)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Сбросить доступ устройства</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {/* ── РЕЖИМ 3: ЖУРНАЛ БЕЗОПАСНОСТИ ────────────────────────────── */}
      {viewMode === 'AUDIT' && (
        <Panel
          title="События авторизации и аудит подключений"
          count={data?.auditEvents?.length ?? 0}
          right={<span className="text-[12px]" style={{ color: 'var(--text-3)' }}>События смены {session.room}</span>}
        >
          {(!data?.auditEvents || data.auditEvents.length === 0) ? (
            <div className="py-8 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
              Журнал событий пуст
            </div>
          ) : (
            <div className="space-y-1.5 pt-1">
              {data.auditEvents.map(evt => {
                const isDanger = evt.type.includes('revoked') || evt.type.includes('fail');
                return (
                  <div
                    key={evt.id}
                    className="p-2.5 rounded border text-[12.5px] flex items-center justify-between gap-3"
                    style={{
                      background: isDanger ? 'var(--danger-soft)' : 'var(--surface-2)',
                      borderColor: isDanger ? 'var(--danger)' : 'var(--border)'
                    }}
                  >
                    <div className="flex items-center gap-2.5">
                      {isDanger ? (
                        <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                      ) : (
                        <Shield className="w-4 h-4 text-emerald-400 shrink-0" />
                      )}
                      <div>
                        <div className="font-medium">
                          <span className="font-bold text-white">{evt.actor}</span>
                          <span className="mx-1.5" style={{ color: 'var(--text-3)' }}>·</span>
                          <span>
                            {evt.type === 'login' && 'Успешный вход в систему'}
                            {evt.type === 'connect' && 'Подключение WebSocket'}
                            {evt.type === 'session_revoked' && 'Принудительный отзыв сессии'}
                            {evt.type === 'device_revoked' && 'Сброс доступа устройства'}
                            {evt.type === 'registered' && 'Регистрация пользователя'}
                            {!['login', 'connect', 'session_revoked', 'device_revoked', 'registered'].includes(evt.type) && evt.type}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono mt-0.5" style={{ color: 'var(--text-3)' }}>
                          IP: {evt.ip || '—'} {evt.device ? `· отпечаток #${evt.device}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="num text-[11.5px] shrink-0" style={{ color: 'var(--text-3)' }}>
                      {formatClock(evt.ts)} ({timeAgo(evt.ts)})
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      )}

      {/* ── Модальное окно подтверждения отзыва ──────────────────────── */}
      {targetToRevoke && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="ui-panel w-full max-w-md p-5 space-y-4 border shadow-xl" style={{ background: 'var(--surface)', borderColor: 'var(--danger)' }}>
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-full" style={{ background: 'var(--danger-soft)' }}>
                <AlertTriangle className="w-5 h-5" style={{ color: 'var(--danger)' }} />
              </div>
              <div className="flex-1">
                <h3 className="font-bold text-[16px]">Подтверждение отзыва доступа</h3>
                <p className="text-[12.5px] mt-1.5 leading-relaxed" style={{ color: 'var(--text-2)' }}>
                  Вы уверены, что хотите завершить <b>{targetToRevoke.label}</b>?
                  Клиент будет немедленно отключён от системы, а токен авторизации аннулирован.
                </p>
                {targetToRevoke.isSelf && (
                  <Inset tone="danger" className="mt-2.5">
                    <b>Внимание:</b> Это ваша текущая активная сессия. После завершения вы будете перенаправлены на экран входа.
                  </Inset>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
              <button
                className="ui-btn"
                onClick={() => setTargetToRevoke(null)}
                disabled={revoking}
              >
                Отмена
              </button>
              <button
                className="ui-btn ui-btn-danger"
                onClick={() => void handleRevokeConfirm()}
                disabled={revoking}
              >
                {revoking ? 'Отзываю…' : 'Завершить сессию'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
