/**
 * Минимальный клиент Telegram Bot API без зависимостей: fetch, FormData для
 * фотографий и стикеров, длинный опрос getUpdates.
 *
 * Ошибка API бросается с кодом; при 429 (слишком часто) запрос повторяется
 * один раз через указанное Telegram время.
 */

export class TelegramError extends Error {
  constructor(method, body) {
    super(`${method}: ${body?.description || 'ошибка Telegram'}`);
    this.code = body?.error_code ?? 0;
    this.retryAfter = body?.parameters?.retry_after ?? 0;
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * @param {string} token
 * @param {{ fetchImpl?: typeof fetch, base?: string }} [opts]
 */
export function createTelegramApi(token, { fetchImpl = fetch, base = 'https://api.telegram.org' } = {}) {
  const url = method => `${base}/bot${token}/${method}`;

  /**
   * @param {string} method
   * @param {Record<string, any>} [params]
   * @param {Record<string, { data: Uint8Array, filename: string, type: string }>} [files]
   * @param {AbortSignal} [signal]
   */
  async function call(method, params = {}, files, signal) {
    for (let attempt = 0; ; attempt++) {
      let body;
      const headers = {};
      if (files) {
        body = new FormData();
        for (const [k, v] of Object.entries(params)) if (v !== undefined) body.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
        for (const [k, f] of Object.entries(files)) body.append(k, new Blob([f.data], { type: f.type }), f.filename);
      } else {
        body = JSON.stringify(params);
        headers['content-type'] = 'application/json';
      }
      const res = await fetchImpl(url(method), { method: 'POST', body, headers, signal });
      const json = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
      if (json.ok) return json.result;
      const err = new TelegramError(method, json);
      if (err.code === 429 && attempt === 0 && err.retryAfter <= 30) { await sleep(err.retryAfter * 1000); continue; }
      throw err;
    }
  }

  return { call };
}

/**
 * Длинный опрос: обновления по одному передаются в onUpdate. Возвращает
 * функцию остановки.
 */
export function startPolling(api, onUpdate, { timeoutSec = 25, onError = e => console.warn('[bot]', e.message) } = {}) {
  let offset = 0;
  let stopped = false;
  const ctl = new AbortController();
  (async () => {
    while (!stopped) {
      try {
        const updates = await api.call('getUpdates', { offset, timeout: timeoutSec, allowed_updates: ['message', 'callback_query'] }, undefined, ctl.signal);
        for (const u of updates) {
          offset = u.update_id + 1;
          try { await onUpdate(u); } catch (e) { onError(e); }
        }
      } catch (e) {
        if (stopped) break;
        onError(e);
        await sleep(3000);
      }
    }
  })();
  return () => { stopped = true; ctl.abort(); };
}
