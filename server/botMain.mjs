/**
 * Запуск бота Telegram на сервере: API, картинки маршрутов (SVG → PNG через
 * resvg со шрифтом из комплекта), стикеры, длинный опрос.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTelegramApi, startPolling } from './telegram.mjs';
import { LineOpsBot, setupBotProfile } from './bot.mjs';
import { ensureStickerSet } from './stickers.mjs';
import { createHash } from 'node:crypto';
import { createLogger } from './log.mjs';

const fontPath = fileURLToPath(new URL('./fonts/GolosText.ttf', import.meta.url));

async function pngRenderer(log) {
  try {
    const { Resvg } = await import('@resvg/resvg-js');
    readFileSync(fontPath);
    return svg => new Resvg(svg, { font: { fontFiles: [fontPath], loadSystemFonts: false, defaultFontFamily: 'Golos Text' } }).render().asPng();
  } catch (e) {
    log.warn('картинки маршрутов недоступны — маршрут уйдёт текстом', { err: e });
    return undefined;
  }
}

/**
 * Аватар бота — фирменный знак. Загружается, когда файл изменился (хэш в базе):
 * метод setMyProfilePhoto есть не у всех версий Bot API — тогда остаётся то,
 * что поставлено в @BotFather (/setuserpic), и это не ошибка.
 */
async function ensureAvatar(api, store, log) {
  const file = fileURLToPath(new URL('./brand/bot-avatar.png', import.meta.url));
  let data;
  try { data = readFileSync(file); } catch { return; }
  const hash = createHash('sha1').update(data).digest('hex');
  if (store.getMeta('tg_avatar') === hash) return;
  try {
    await api.call('setMyProfilePhoto', { photo: { type: 'static', photo: 'attach://avatar' } }, { avatar: { data, filename: 'avatar.png', type: 'image/png' } });
    store.setMeta('tg_avatar', hash);
    log.info('аватар бота обновлён');
  } catch (e) {
    log.warn('аватар не поставлен — загрузите docs/brand/bot-avatar.png через @BotFather → /setuserpic', { err: e });
  }
}

export async function startTelegramBot({ token, rooms, store, lib, openStand = false, auth = null, log = createLogger({ base: { mod: 'bot' } }) }) {
  const api = createTelegramApi(token);
  const me = await api.call('getMe');
  await setupBotProfile(api);
  await ensureAvatar(api, store, log);
  const stickers = await ensureStickerSet({ api, store, botUsername: me.username }).catch(e => {
    log.warn('стикеры не подключены', { err: e });
    return null;
  });
  const bot = new LineOpsBot({
    rooms, store, api, lib, renderPng: await pngRenderer(log), stickers, botUsername: me.username, openStand, auth,
    log: (...a) => log.warn('bot', { detail: a.map(x => (x instanceof Error ? x.message : String(x))).join(' ') })
  });
  bot.restore();
  const stopPolling = startPolling(api, async u => {
    // Набор стикеров создаётся от имени первого написавшего, если его ещё нет
    if (stickers && !stickers.ready && u.message?.from && !u.message.from.is_bot) stickers.tryCreate(u.message.from.id);
    await bot.handleUpdate(u);
  }, { onError: e => log.warn('telegram_error', { err: e }) });
  log.info('bot_started', { username: me.username, chats: store.tgLinks().length });
  return () => { stopPolling(); bot.stop(); };
}
