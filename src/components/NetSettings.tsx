/**
 * ============================================================================
 * НАСТРОЙКИ: СЕРВЕРЫ И СВЯЗЬ (NET SETTINGS)
 * ----------------------------------------------------------------------------
 * Список маршрутов до сервера смены: прямые адреса и узлы LineProxy. У каждого
 * виден статус и задержка; порядок списка — приоритет. «Авто» берёт первый
 * живой маршрут и сам переключается при сбое, «Закреплён» держит выбранный.
 * Добавить маршрут можно ссылкой-приглашением lineproxy://… (её печатает узел
 * на VPS) или прямым адресом http://…
 * ============================================================================
 */
import React, { useEffect, useState } from 'react';
import { X, ArrowUp, ArrowDown, Trash2, RefreshCw, ShieldCheck, Server, Plus, Laptop, Copy, Play, Square } from 'lucide-react';
import { net, describeEndpoint, type Endpoint } from '../services/net';
import { isDesktopApp, getDesktopApi, getDesktopLineProxyStatus, copyDesktopText, initDesktopProtocolBridge } from '../services/desktop';
import type { DesktopLineProxyStatus } from '../types/desktop';

/** Перерисовка при любом изменении менеджера маршрутов */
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
    <div className="ui-card p-3" style={{ opacity: e.enabled ? 1 : 0.55, borderColor: isActive ? 'var(--accent)' : undefined }}>
      <div className="flex items-start gap-2.5">
        <span className="mt-1.5 w-2.5 h-2.5 rounded-full shrink-0" style={{ background: STATE_COLOR[st.state] }} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[14px] font-semibold truncate">{e.name}</span>
            <span className={`ui-tag ${e.kind === 'lineproxy' ? 'ui-tag-accent' : ''}`}>
              {e.kind === 'lineproxy' ? <><ShieldCheck className="w-3 h-3" /> LineProxy</> : <><Server className="w-3 h-3" /> прямой</>}
            </span>
            {isActive && <span className="ui-tag ui-tag-ok">используется</span>}
          </div>
          <div className="num text-[12px] truncate" style={{ color: 'var(--text-3)' }}>{describeEndpoint(e)}</div>
          <div className="text-[12px] mt-0.5" style={{ color: STATE_COLOR[st.state] }}>
            {STATE_TEXT[st.state]}{st.state === 'ok' && st.ms != null ? ` · ${st.ms} мс` : ''}{st.state === 'down' && st.error ? ` · ${st.error}` : ''}
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button className="ui-btn ui-btn-sm" onClick={() => void net.checkAll(e.id)} title="Проверить связь"><RefreshCw className="w-3.5 h-3.5" /> Проверить</button>
        <button className="ui-btn ui-btn-sm" onClick={() => net.setMode(pinned ? 'auto' : 'pinned', pinned ? null : e.id)} title={pinned ? 'Вернуть автовыбор' : 'Использовать только этот маршрут'}>
          {pinned ? 'Открепить' : 'Закрепить'}
        </button>
        <button className="ui-btn ui-btn-sm" onClick={() => net.update(e.id, { enabled: !e.enabled })}>{e.enabled ? 'Выключить' : 'Включить'}</button>
        <span className="flex-1" />
        <button className="ui-btn ui-btn-sm ui-btn-icon" disabled={index === 0} onClick={() => net.move(e.id, -1)} aria-label="Выше: приоритетнее"><ArrowUp className="w-3.5 h-3.5" /></button>
        <button className="ui-btn ui-btn-sm ui-btn-icon" disabled={index === last} onClick={() => net.move(e.id, 1)} aria-label="Ниже"><ArrowDown className="w-3.5 h-3.5" /></button>
        <button className="ui-btn ui-btn-sm ui-btn-icon ui-btn-danger" onClick={() => net.remove(e.id)} aria-label="Удалить маршрут"><Trash2 className="w-3.5 h-3.5" /></button>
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

  // Статусы свежие, пока окно открыто
  useEffect(() => {
    void net.checkAll();
    const t = window.setInterval(() => { void net.checkAll(); }, 15_000);
    return () => window.clearInterval(t);
  }, []);

  // Слушаем протокольные ссылки и статус встроенного прокси в десктопном режиме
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true" aria-label="Серверы и связь" onClick={onClose}>
      <div className="ui-panel w-full max-w-lg max-h-[92vh] flex flex-col" onClick={ev => ev.stopPropagation()}>
        <div className="p-4 flex items-start justify-between gap-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <h3 className="text-[16px] font-bold">Серверы и связь</h3>
          </div>
          <button type="button" className="ui-btn ui-btn-icon shrink-0" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="ui-seg">
              <button type="button" data-active={mode === 'auto'} onClick={() => net.setMode('auto', null)}>Авто</button>
              <button type="button" data-active={mode === 'pinned'} disabled={list.length === 0} onClick={() => net.setMode('pinned', net.active?.id ?? list[0]?.id ?? null)}>Закреплён</button>
            </div>
            <button className="ui-btn ui-btn-sm" onClick={() => void net.checkAll()}><RefreshCw className="w-3.5 h-3.5" /> Проверить все</button>
          </div>
          <p className="text-[12px] -mt-1" style={{ color: 'var(--text-3)' }}>
            {mode === 'auto' ? 'Авто: первый живой маршрут по списку, порядок списка — приоритет.' : 'Закреплён: используется только выбранный маршрут.'}
          </p>

          {list.length === 0 ? (
            <div className="ui-card p-4 text-[13px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
              Маршрутов пока нет: приложение работает по адресу, с которого открыто. Добавьте узел LineProxy или прямой адрес ниже,
              чтобы связь не зависела от одной дороги.
            </div>
          ) : list.map((e, i) => <Row key={e.id} e={e} index={i} last={list.length - 1} />)}

          {isDesktop && (
            <div className="ui-card p-3 space-y-2" style={{ borderColor: 'var(--accent)' }}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-[13px]">
                  <Laptop className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                  <span>LineOps Desktop · Встроенный LineProxy</span>
                </div>
                <span className={`ui-tag ${proxyStatus?.running ? 'ui-tag-ok' : ''}`}>
                  {proxyStatus?.running ? `активен :${proxyStatus.port}` : 'остановлен'}
                </span>
              </div>
              <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                Локальный промежуточный узел работает прямо в приложении без внешних серверов. Поддерживаются протоколы <code>lineproxy://</code> и <code>lineops://</code>.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  className={`ui-btn ui-btn-sm ${proxyStatus?.running ? 'ui-btn-danger' : 'ui-btn-primary'}`}
                  disabled={proxyLoading}
                  onClick={toggleDesktopProxy}
                >
                  {proxyStatus?.running ? <><Square className="w-3.5 h-3.5" /> Остановить узел</> : <><Play className="w-3.5 h-3.5" /> Запустить локальный узел</>}
                </button>
                {proxyStatus?.link && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-sm"
                    onClick={() => {
                      copyDesktopText(proxyStatus.link!);
                    }}
                    title="Скопировать ссылку-приглашение встроенного узла"
                  >
                    <Copy className="w-3.5 h-3.5" /> Скопировать ссылку
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="ui-card p-3 space-y-2">
            <div className="ui-label">Добавить маршрут</div>
            <textarea
              className="ui-input"
              style={{ height: 76, paddingTop: 8, resize: 'none', fontFamily: "'Montserrat Alternates', sans-serif", fontSize: 12 }}
              placeholder="lineproxy://203.0.113.7:8443?k=…   или   http://192.168.0.5:8091/"
              value={text}
              onChange={e => setText(e.target.value)}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            <div className="flex gap-2">
              <input className="ui-input" placeholder="Название (необязательно)" value={name} onChange={e => setName(e.target.value)} maxLength={40} />
              <button className="ui-btn ui-btn-primary shrink-0" disabled={!text.trim()} onClick={add}><Plus className="w-4 h-4" /> Добавить</button>
            </div>
            {error && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }}>{error}</div>}
          </div>
        </div>
      </div>
    </div>
  );
};

export default NetSettings;
