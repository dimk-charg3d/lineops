/**
 * Вебхуки: событие смены уходит POST-запросом на адрес внешней системы.
 * Подпись: X-LineOps-Signature = sha256=HMAC(секрет, `${X-LineOps-Timestamp}.${тело}`) — получатель
 * проверяет, что запрос от нас и свежий. Доставка «хотя бы один раз»: при ошибке ещё две попытки;
 * получатель отбрасывает повтор по X-LineOps-Event-Id. Подряд много отказов — вебхук выключается.
 */
import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export const WEBHOOK_EVENTS = [
  'call.created', 'call.assigned', 'call.crew_accepted', 'call.crew_declined', 'call.crew_arrived', 'call.work_started', 'call.inspected', 'call.mcc_pending', 'call.mcc_decided', 'call.completed', 'call.cancelled', 'call.priority_changed',
  'defect.deferred',
  'sla.risk', 'sla.breached', 'part.planned', 'part.delivered', 'request.created', 'request.accepted', 'request.rejected', 'anomaly.raised', 'anomaly.resolved', 'emergency.declared', 'emergency.all_sheltered', 'emergency.cleared', 'ping'
];
const RETRY_MS = [1000, 5000];
const TIMEOUT_MS = 5000;
const DISABLE_AFTER = 20;

const privateBlockList = new BlockList();
// IPv4: частные, локальные, петлевые, служебные и зарезервированные диапазоны
privateBlockList.addSubnet('0.0.0.0', 8, 'ipv4');
privateBlockList.addSubnet('10.0.0.0', 8, 'ipv4');
privateBlockList.addSubnet('100.64.0.0', 10, 'ipv4');
privateBlockList.addSubnet('127.0.0.0', 8, 'ipv4');
privateBlockList.addSubnet('169.254.0.0', 16, 'ipv4');
privateBlockList.addSubnet('172.16.0.0', 12, 'ipv4');
privateBlockList.addSubnet('192.0.0.0', 24, 'ipv4');
privateBlockList.addSubnet('192.0.2.0', 24, 'ipv4');
privateBlockList.addSubnet('192.168.0.0', 16, 'ipv4');
privateBlockList.addSubnet('198.18.0.0', 15, 'ipv4');
privateBlockList.addSubnet('198.51.100.0', 24, 'ipv4');
privateBlockList.addSubnet('203.0.113.0', 24, 'ipv4');
privateBlockList.addSubnet('224.0.0.0', 4, 'ipv4');
privateBlockList.addSubnet('240.0.0.0', 4, 'ipv4');
privateBlockList.addAddress('255.255.255.255', 'ipv4');

// IPv6: петлевые, локальные (ULA, link-local, site-local), NAT64, 6to4, IPv4-совместимые
privateBlockList.addAddress('::', 'ipv6');
privateBlockList.addAddress('::1', 'ipv6');
privateBlockList.addSubnet('::', 96, 'ipv6');
privateBlockList.addSubnet('64:ff9b::', 96, 'ipv6');
privateBlockList.addSubnet('64:ff9b:1::', 48, 'ipv6');
privateBlockList.addSubnet('100::', 64, 'ipv6');
privateBlockList.addSubnet('2001:db8::', 32, 'ipv6');
privateBlockList.addSubnet('2001:10::', 28, 'ipv6');
privateBlockList.addSubnet('2001:20::', 28, 'ipv6');
privateBlockList.addSubnet('2002::', 16, 'ipv6');
privateBlockList.addSubnet('fc00::', 7, 'ipv6');
privateBlockList.addSubnet('fe80::', 10, 'ipv6');
privateBlockList.addSubnet('fec0::', 10, 'ipv6');
privateBlockList.addSubnet('ff00::', 8, 'ipv6');

/** Адрес из внутренней сети: туда сервер по чужой просьбе не ходит (иначе вебхук становится сканером внутренней сети) */
export function isPrivateAddress(ip) {
  if (typeof ip !== 'string') return true;
  const raw = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const ver = isIP(raw);
  if (!ver) return true;
  return privateBlockList.check(raw, ver === 4 ? 'ipv4' : 'ipv6');
}

export const sign = (secret, timestamp, body) => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

export class WebhookSender {
  /** @param {{ now: () => number, log: any, metrics: any, fetchImpl?: typeof fetch, allowPrivate?: boolean, onChange: () => void, resolve?: (host: string) => Promise<string[]> }} deps */
  constructor({ now, log, metrics, fetchImpl = fetch, allowPrivate = false, onChange, resolve }) {
    Object.assign(this, { now, log, metrics, fetchImpl, allowPrivate, onChange });
    this.resolve = resolve ?? (async host => (await lookup(host, { all: true })).map(r => r.address));
    this.timers = new Set();
  }

  /** @returns {Promise<string|null>} код ошибки или null */
  async checkUrl(raw) {
    let url;
    try { url = new URL(raw); } catch { return 'bad_webhook_url'; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'bad_webhook_url';
    if (url.username || url.password) return 'bad_webhook_url';
    if (this.allowPrivate) return null;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost') return 'webhook_private_address';
    try {
      const addrs = isIP(host) ? [host] : await this.resolve(host);
      return addrs.length === 0 ? 'webhook_unresolved' : addrs.some(isPrivateAddress) ? 'webhook_private_address' : null;
    } catch { return 'webhook_unresolved'; }
  }

  deliver(hook, event, attempt = 0) {
    const body = JSON.stringify(event);
    const run = async () => {
      let status = 0, error = null;
      const blocked = await this.checkUrl(hook.url);
      if (blocked) error = blocked;
      else {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
        const ts = String(Math.floor(this.now() / 1000));
        try {
          const res = await this.fetchImpl(hook.url, {
            method: 'POST', body, signal: ctl.signal, redirect: 'manual',
            headers: { 'content-type': 'application/json', 'user-agent': 'LineOps-Webhook/1', 'x-lineops-event': event.type, 'x-lineops-event-id': String(event.id), 'x-lineops-timestamp': ts, 'x-lineops-signature': sign(hook.secret, ts, body) }
          });
          status = res.status;
          if (status < 200 || status >= 300) error = `http_${status}`;
        } catch (e) { error = e.name === 'AbortError' ? 'timeout' : 'network'; } finally { clearTimeout(timer); }
      }
      this.metrics.inc('lineops_webhooks_total', 'Доставка вебхуков', { result: error ? 'fail' : 'ok' });
      hook.lastAt = this.now();
      hook.lastStatus = status;
      hook.lastError = error;
      if (!error) { hook.failures = 0; this.onChange(); return; }
      hook.failures = (hook.failures ?? 0) + 1;
      this.log.warn('webhook_failed', { id: hook.id, event: event.type, error, attempt });
      if (hook.failures >= DISABLE_AFTER) hook.disabled = true;
      this.onChange();
      if (attempt < RETRY_MS.length && !hook.disabled) {
        const t = setTimeout(() => { this.timers.delete(t); this.deliver(hook, event, attempt + 1); }, RETRY_MS[attempt]);
        t.unref?.();
        this.timers.add(t);
      }
    };
    return run().catch(e => this.log.error('webhook_crashed', { err: e }));
  }

  close() { for (const t of this.timers) clearTimeout(t); this.timers.clear(); }
}
