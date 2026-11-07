/**
 * Кабинет начальника смены → «Интеграции»: кто подключён к смене извне. Ключи для внешних систем
 * (ЦУП, ТОиР, склад, трекеры), адреса вебхуков и последние события — то, что уходит наружу.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Radio, Webhook } from 'lucide-react';
import { apiFetch, type Session } from '../services/serverLink';
import { Inset, Panel } from './ui';

interface ApiKey { id: string; name: string; scopes: string[]; lastUsedAt?: string; expiresAt?: string }
interface Hook { id: string; url: string; events: string[]; disabled?: boolean; lastStatus?: number; lastError?: string | null }
interface FeedEvent { id: number; type: string; at: string; data: { stand?: string; callId?: string; part?: string } }

const SCOPE_LABEL: Record<string, string> = {
  'calls:write': 'вызовы', 'requests:write': 'заявки', 'workers:write': 'сотрудники и GPS', 'parts:write': 'склад ЗИП', 'emergency:write': 'ЧС: объявление и отбой',
  'crew:write': 'ответы инженеров', 'catalog:write': 'каталог неисправностей', 'shift:write': 'регламент и парк', 'audit:read': 'журнал и архив', webhooks: 'вебхуки', override: 'решения начальника (AOG, ручное назначение, решение MCC)'
};
const EVENT_LABEL: Record<string, string> = {
  'call.created': 'Вызов создан', 'call.assigned': 'Назначена бригада', 'call.crew_arrived': 'Бригада у борта', 'call.work_started': 'Работы начаты', 'call.completed': 'Вызов закрыт',
  'emergency.declared': 'Объявлена ЧС', 'emergency.all_sheltered': 'ЧС: все в укрытии', 'emergency.cleared': 'Отбой ЧС',
  'call.inspected': 'Осмотр: что нашли', 'call.mcc_pending': 'Нужно решение MCC', 'call.mcc_decided': 'Решение MCC', 'defect.deferred': 'Дефект отложен по MEL',
  'call.cancelled': 'Вызов отменён', 'call.priority_changed': 'Сменился приоритет', 'sla.risk': 'Риск норматива', 'sla.breached': 'Норматив нарушен', 'part.planned': 'План доставки детали',
  'part.delivered': 'Деталь у борта', 'request.created': 'Заявка извне', 'request.accepted': 'Заявка принята', 'request.rejected': 'Заявка отклонена',
  'call.crew_accepted': 'Инженер принял вызов', 'call.crew_declined': 'Инженер отказался',
  'anomaly.raised': 'Аномалия', 'anomaly.resolved': 'Аномалия снята'
};

export const IntegrationsTab: React.FC<{ session: Session }> = ({ session }) => {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['calls:write', 'requests:write']);
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    const res = await apiFetch(`api/v1/${path}`, undefined, {
      method, cache: 'no-store', headers: { authorization: `Bearer ${session.token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.message ?? 'Сервер не ответил');
    return json;
  }, [session.token]);

  const reload = useCallback(async () => {
    try {
      const [k, h, e] = await Promise.all([call('keys'), call('webhooks'), call('events?limit=500')]);
      setKeys(k.items);
      setHooks(h.items);
      setEvents(e.items.slice(-12).reverse());
      setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [call]);

  useEffect(() => { reload(); const t = setInterval(reload, 3000); return () => clearInterval(t); }, [reload]);

  const act = async (fn: () => Promise<void>) => {
    try { await fn(); await reload(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="grid gap-3 lg:grid-cols-2 items-start max-w-[1400px]">
      {error && <div className="lg:col-span-2"><Inset tone="danger">{error}</Inset></div>}
      {secret && (
        <div className="lg:col-span-2">
          <Inset tone="warn">
            <div className="text-[12.5px] mb-1">{secret.label}: показывается один раз, сохраните его сейчас.</div>
            <code className="num text-[12.5px] break-all select-all">{secret.value}</code>
          </Inset>
        </div>
      )}

      <Panel title="Ключи внешних систем" icon={<KeyRound className="w-4 h-4" />}>
        <form className="space-y-2 mb-3" onSubmit={e => {
          e.preventDefault();
          act(async () => {
            const k = await call('keys', 'POST', { name, scopes });
            setSecret({ label: `Ключ «${k.name}»`, value: k.key });
            setName('');
          });
        }}>
          <input className="ui-input w-full" placeholder="Кто подключается: ЦУП, склад, трекеры" value={name} onChange={e => setName(e.target.value)} />
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12.5px]">
            {Object.entries(SCOPE_LABEL).map(([s, label]) => (
              <label key={s} className="flex items-center gap-1.5 cursor-pointer">
                <input type="checkbox" checked={scopes.includes(s)} onChange={e => setScopes(e.target.checked ? [...scopes, s] : scopes.filter(x => x !== s))} />{label}
              </label>
            ))}
          </div>
          <button className="ui-btn ui-btn-sm" disabled={name.trim().length < 2}>Выпустить ключ</button>
        </form>
        {keys.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Ключей нет. Ключ принадлежит аэропорту и продолжает работать в следующих сменах. Чтение доступно любому ключу.</div>}
        <div className="space-y-1.5">
          {keys.map(k => (
            <div key={k.id} className="flex items-center gap-2 text-[12.5px]">
              <span className="font-medium shrink-0">{k.name}</span>
              <span className="truncate flex-1" style={{ color: 'var(--text-3)' }} title={k.scopes.join(', ')}>
                {k.lastUsedAt ? `обращался ${new Date(k.lastUsedAt).toLocaleTimeString('ru-RU')}` : 'ещё не обращался'}
              </span>
              <button className="ui-btn ui-btn-sm" onClick={() => act(async () => { const r = await call(`keys/${k.id}/rotate`, 'POST'); setSecret({ label: `Новый ключ «${k.name}», старый больше не действует`, value: r.key }); })}>Заменить</button>
              <button className="ui-btn ui-btn-sm" onClick={() => act(() => call(`keys/${k.id}`, 'DELETE'))}>Отозвать</button>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Вебхуки: события уходят сами" icon={<Webhook className="w-4 h-4" />}>
        <form className="flex gap-2 mb-3" onSubmit={e => {
          e.preventDefault();
          act(async () => {
            const h = await call('webhooks', 'POST', { url });
            setSecret({ label: 'Секрет подписи вебхука', value: h.secret });
            setUrl('');
          });
        }}>
          <input className="ui-input flex-1 min-w-0" placeholder="https://адрес-системы/hook" value={url} onChange={e => setUrl(e.target.value)} />
          <button className="ui-btn ui-btn-sm shrink-0" disabled={!url.trim()}>Добавить</button>
        </form>
        {hooks.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Адресов нет. Если сеть не пропускает входящие запросы, система может сама читать ленту событий.</div>}
        <div className="space-y-1.5">
          {hooks.map(h => (
            <div key={h.id} className="flex items-center gap-2 text-[12.5px]">
              <span className="truncate flex-1 num" title={h.url}>{h.url}</span>
              <span className={`ui-tag ${h.disabled || h.lastError ? 'ui-tag-warn' : 'ui-tag-ok'}`}>{h.disabled ? 'выключен' : h.lastError ? h.lastError : h.lastStatus ? `ответ ${h.lastStatus}` : 'ждёт событий'}</span>
              <button className="ui-btn ui-btn-sm" onClick={() => act(() => call(`webhooks/${h.id}/test`, 'POST'))}>Проверить</button>
              <button className="ui-btn ui-btn-sm" onClick={() => act(() => call(`webhooks/${h.id}`, 'DELETE'))}>Удалить</button>
            </div>
          ))}
        </div>
      </Panel>

      <div className="lg:col-span-2">
        <Panel title="Что уходит наружу" icon={<Radio className="w-4 h-4" />} right={<a className="ui-btn ui-btn-sm" href="api/docs" target="_blank" rel="noreferrer">Описание API</a>}>
          {events.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Событий пока нет.</div>}
          <div className="space-y-1">
            {events.map(e => (
              <div key={e.id} className="flex items-center gap-3 text-[12.5px]">
                <span className="num shrink-0" style={{ color: 'var(--text-3)' }}>{new Date(e.at).toLocaleTimeString('ru-RU')}</span>
                <span className="shrink-0">{EVENT_LABEL[e.type] ?? e.type}</span>
                <span className="truncate" style={{ color: 'var(--text-3)' }}>{[e.data.stand, e.data.part].filter(Boolean).join(' · ')}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
};
