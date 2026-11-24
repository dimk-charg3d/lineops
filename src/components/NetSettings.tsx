/**
 * ============================================================================
 * НАСТРОЙКИ: СЕРВЕРЫ И СВЯЗЬ (NET SETTINGS)
 * ============================================================================
 */
import React, { useEffect, useState } from 'react';
import { X, ArrowUp, ArrowDown, Trash2, RefreshCw, ShieldCheck, Server, Plus, Laptop, Copy, Play, Square, Pin, Power, Layers, Compass } from 'lucide-react';
import { net, describeEndpoint, type Endpoint } from '../services/net';
import { isDesktopApp, getDesktopApi, getDesktopLineProxyStatus, copyDesktopText, initDesktopProtocolBridge } from '../services/desktop';
import type { DesktopLineProxyStatus } from '../types/desktop';

function useNet() {
  const [, tick] = useState(0);
  useEffect(() => net.subscribe(() => tick(n => n + 1)), []);
}

const STATE_TEXT = { unknown: 'не проверен', checking: 'проверка…', ok: 'на связи', down: 'нет связи' } as const;
const STATE_COLOR = { unknown: 'var(--text-3)', checking: 'var(--warn)', ok: 'var(--ok)', down: 'var(--danger)' } as const;

const Row: React.FC<{ e: Endpoint; index: number; last: number }> = ({ e, index, last }) => {
  const st = net.statusOf(e.id);
  const isActive = net.active?.id === e.id;
  const pinned = net.config.mode === 'pinned' && net.config.pinnedId === e.id;

  return (
    <div
      className="py-2 px-1 border-b last:border-b-0 flex items-center justify-between gap-2"
      style={{ borderColor: 'var(--border)', opacity: e.enabled ? 1 : 0.5 }}
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: STATE_COLOR[st.state] }} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[13px] font-semibold truncate">{e.name}</span>
            <span className={`text-[10.5px] px-1.5 py-0.2 rounded font-medium ${e.kind === 'lineproxy' ? 'text-[var(--accent)] bg-[var(--accent-soft)]' : 'text-[var(--text-3)] bg-[var(--surface-3)]'}`}>
              {e.kind === 'lineproxy' ? 'LineProxy' : 'прямой'}
            </span>
            {isActive && <span className="text-[10.5px] px-1.5 py-0.2 rounded font-medium text-[var(--ok)] bg-[var(--ok-soft)]">активен</span>}
            {pinned && <span className="text-[10.5px] px-1.5 py-0.2 rounded font-medium text-[var(--warn)] bg-[var(--warn-soft)]">закреплён</span>}
          </div>
          <div className="text-[11.5px] flex items-center gap-2 text-[var(--text-3)] truncate mt-0.5">
            <span className="num truncate">{describeEndpoint(e)}</span>
            <span>·</span>
            <span style={{ color: STATE_COLOR[st.state] }}>
              {STATE_TEXT[st.state]}{st.state === 'ok' && st.ms != null ? ` ${st.ms} мс` : ''}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-icon"
          onClick={() => void net.checkAll(e.id)}
          title="Проверить"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          className={`ui-btn ui-btn-sm ui-btn-icon ${pinned ? 'ui-btn-primary' : ''}`}
          onClick={() => net.setMode(pinned ? 'auto' : 'pinned', pinned ? null : e.id)}
          title={pinned ? 'Открепить' : 'Закрепить'}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          className={`ui-btn ui-btn-sm ui-btn-icon ${!e.enabled ? 'opacity-40' : ''}`}
          onClick={() => net.update(e.id, { enabled: !e.enabled })}
          title={e.enabled ? 'Выключить' : 'Включить'}
        >
          <Power className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-icon"
          disabled={index === 0}
          onClick={() => net.move(e.id, -1)}
          title="Выше"
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-icon"
          disabled={index === last}
          onClick={() => net.move(e.id, 1)}
          title="Ниже"
        >
          <ArrowDown className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-icon ui-btn-danger"
          onClick={() => net.remove(e.id)}
          title="Удалить"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export const NetSettings: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useNet();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [proxyStatus, setProxyStatus] = useState<DesktopLineProxyStatus | null>(null);
  const [proxyLoading, setProxyLoading] = useState(false);
  const isDesktop = isDesktopApp();

  useEffect(() => {
    void net.checkAll();
    const t = window.setInterval(() => { void net.checkAll(); }, 15_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (!isDesktop) return;
    const unbind = initDesktopProtocolBridge((link) => {
      net.handleProtocolLink(link);
    });
    void getDesktopLineProxyStatus().then(setProxyStatus);
    return unbind;
  }, [isDesktop]);

  const toggleDesktopProxy = async () => {
    const api = getDesktopApi();
    if (!api) return;
    setProxyLoading(true);
    try {
      if (proxyStatus?.running) {
        const res = await api.stopLineProxy();
        setProxyStatus(res.status);
      } else {
        const res = await api.startLineProxy();
        setProxyStatus(res.status);
        if (res.status?.link) {
          net.handleProtocolLink(res.status.link);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось изменить состояние LineProxy');
    } finally {
      setProxyLoading(false);
    }
  };

  const add = () => {
    setError(null);
    try {
      const e = net.addAny(text, name || undefined);
      setText(''); setName('');
      void net.checkAll(e.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось добавить');
    }
  };

  const list = net.config.endpoints;
  const mode = net.config.mode;

  const [underlayEnabled, setUnderlayEnabled] = useState(() => {
    try {
      const v = localStorage.getItem('lineops.navigator.underlay_enabled');
      return v == null ? true : v === 'true';
    } catch { return true; }
  });
  const [underlayOpacity, setUnderlayOpacity] = useState(() => {
    try {
      const v = localStorage.getItem('lineops.navigator.underlay_opacity');
      if (v != null) {
        const n = parseFloat(v);
        if (!isNaN(n) && n >= 0.05 && n <= 1) return n;
      }
    } catch {}
    return 0.65;
  });

  const handleUnderlayToggle = (enabled: boolean) => {
    setUnderlayEnabled(enabled);
    try { localStorage.setItem('lineops.navigator.underlay_enabled', String(enabled)); } catch {}
    window.dispatchEvent(new Event('lineops:underlay_settings'));
  };

  const handleOpacityChange = (opacity: number) => {
    setUnderlayOpacity(opacity);
    try { localStorage.setItem('lineops.navigator.underlay_opacity', String(opacity)); } catch {}
    window.dispatchEvent(new Event('lineops:underlay_settings'));
  };

  const [autoRotate, setAutoRotate] = useState(() => {
    try {
      const v = localStorage.getItem('lineops.navigator.autorotate');
      return v == null ? true : v === 'true';
    } catch { return true; }
  });

  const handleAutoRotateToggle = (enabled: boolean) => {
    setAutoRotate(enabled);
    try { localStorage.setItem('lineops.navigator.autorotate', String(enabled)); } catch {}
    window.dispatchEvent(new Event('lineops:underlay_settings'));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true" aria-label="Связь и серверы" onClick={onClose}>
      <div className="ui-panel w-full max-w-lg max-h-[90vh] flex flex-col" onClick={ev => ev.stopPropagation()}>
        <div className="px-4 py-3 flex items-center justify-between border-b" style={{ borderColor: 'var(--border)' }}>
          <span className="text-[15px] font-bold">Связь и серверы</span>
          <button type="button" className="ui-btn ui-btn-icon shrink-0" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="ui-seg">
              <button type="button" data-active={mode === 'auto'} onClick={() => net.setMode('auto', null)}>Авто</button>
              <button type="button" data-active={mode === 'pinned'} disabled={list.length === 0} onClick={() => net.setMode('pinned', net.active?.id ?? list[0]?.id ?? null)}>Закреплён</button>
            </div>
            <button type="button" className="ui-btn ui-btn-sm" onClick={() => void net.checkAll()}><RefreshCw className="w-3.5 h-3.5" /> Проверить</button>
          </div>

          <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
            {list.length === 0 ? (
              <div className="py-4 text-[12.5px] text-center" style={{ color: 'var(--text-3)' }}>
                Нет добавленных маршрутов
              </div>
            ) : list.map((e, i) => <Row key={e.id} e={e} index={i} last={list.length - 1} />)}
          </div>

          {isDesktop && (
            <div className="pt-2 border-t flex items-center justify-between gap-2" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-2 text-[12.5px]">
                <Laptop className="w-4 h-4 text-[var(--accent)]" />
                <span className="font-medium">Встроенный LineProxy</span>
                <span className="text-[11px] text-[var(--text-3)]">{proxyStatus?.running ? `:${proxyStatus.port}` : 'выключен'}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className={`ui-btn ui-btn-sm ${proxyStatus?.running ? 'ui-btn-danger' : 'ui-btn-primary'}`}
                  disabled={proxyLoading}
                  onClick={toggleDesktopProxy}
                >
                  {proxyStatus?.running ? 'Стоп' : 'Старт'}
                </button>
                {proxyStatus?.link && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-icon"
                    onClick={() => copyDesktopText(proxyStatus.link!)}
                    title="Скопировать ссылку"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-2)]">
                <Layers className="w-4 h-4 text-[var(--accent)]" />
                <span>Спутниковая подложка</span>
              </div>
              <label className="flex items-center gap-1.5 text-[12px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={underlayEnabled}
                  onChange={e => handleUnderlayToggle(e.target.checked)}
                />
                <span>показывать</span>
              </label>
            </div>

            <div className={`space-y-1 ${underlayEnabled ? '' : 'opacity-40 pointer-events-none'}`}>
              <div className="flex items-center justify-between text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                <span>Степень прозрачности</span>
                <span className="num font-bold">{Math.round(underlayOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.1"
                max="1"
                step="0.05"
                value={underlayOpacity}
                disabled={!underlayEnabled}
                className="w-full accent-[var(--accent)] cursor-pointer"
                onChange={e => handleOpacityChange(parseFloat(e.target.value))}
                aria-label="Степень прозрачности подложки"
              />
              <div className="flex justify-between text-[10px] text-[var(--text-3)] font-mono">
                <span>10%</span>
                <span>50%</span>
                <span>100%</span>
              </div>
            </div>
          </div>

          {/* Автоповорот карты */}
          <div className="pt-2 border-t flex items-center justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2 text-[12.5px] min-w-0">
              <Compass className="w-4 h-4 shrink-0 text-[var(--accent)]" />
              <div className="min-w-0">
                <div className="font-semibold text-[var(--text-2)]">Автоповорот</div>
                <div className="text-[11px] text-[var(--text-3)] truncate">Вращать карту по направлению взгляда</div>
              </div>
            </div>
            <button
              type="button"
              className={`ui-btn ui-btn-sm shrink-0 ${autoRotate ? 'ui-btn-primary' : ''}`}
              onClick={() => handleAutoRotateToggle(!autoRotate)}
              aria-label="Автоповорот"
              title={autoRotate ? 'Выключить автоповорот' : 'Включить автоповорот'}
            >
              {autoRotate ? 'Вкл' : 'Выкл'}
            </button>
          </div>

          <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[12px] font-semibold text-[var(--text-2)]">Добавить маршрут</div>
            <div className="flex gap-2">
              <input
                className="ui-input flex-1 text-[12px]"
                placeholder="lineproxy://... или http://..."
                value={text}
                onChange={e => setText(e.target.value)}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
              />
              <input
                className="ui-input w-28 text-[12px]"
                placeholder="Название"
                value={name}
                onChange={e => setName(e.target.value)}
                maxLength={40}
              />
              <button
                type="button"
                className="ui-btn ui-btn-primary shrink-0"
                disabled={!text.trim()}
                onClick={add}
                title="Добавить"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
            {error && <div className="text-[12px]" style={{ color: 'var(--danger)' }}>{error}</div>}
          </div>
        </div>
      </div>
    </div>
  );
};

export default NetSettings;
