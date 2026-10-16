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

const fontPath = fileURLToPath(new URL('./fonts/GolosText.ttf', import.meta.url));

async function pngRenderer() {
  try {
    const { Resvg } = await import('@resvg/resvg-js');
    readFileSync(fontPath);
    return svg => new Resvg(svg, { font: { fontFiles: [fontPath], loadSystemFonts: false, defaultFontFamily: 'Golos Text' } }).render().asPng();
  } catch (e) {
    console.warn(`[bot] картинки маршрутов недоступны (${e.message}) — маршрут уйдёт текстом`);
    return undefined;
  }
}

/**
 * Аватар бота — фирменный знак. Загружается, когда файл изменился (хэш в базе):
 * метод setMyProfilePhoto есть не у всех версий Bot API — тогда остаётся то,
 * что поставлено в @BotFather (/setuserpic), и это не ошибка.
 */
async function ensureAvatar(api, store) {
  const file = fileURLToPath(new URL('./brand/bot-avatar.png', import.meta.url));
  let data;
  try { data = readFileSync(file); } catch { return; }
  const hash = createHash('sha1').update(data).digest('hex');
  if (store.getMeta('tg_avatar') === hash) return;
  try {
    await api.call('setMyProfilePhoto', { photo: { type: 'static', photo: 'attach://avatar' } }, { avatar: { data, filename: 'avatar.png', type: 'image/png' } });
    store.setMeta('tg_avatar', hash);
    console.log('[bot] аватар бота обновлён');
  } catch (e) {
    console.warn(`[bot] аватар не поставлен (${e.message}) — загрузите docs/brand/bot-avatar.png через @BotFather → /setuserpic`);
  }
}

export async function startTelegramBot({ token, rooms, store, lib }) {
  const api = createTelegramApi(token);
  const me = await api.call('getMe');
  await setupBotProfile(api);
  await ensureAvatar(api, store);
  const stickers = await ensureStickerSet({ api, store, botUsername: me.username }).catch(e => {
    console.warn(`[bot] стикеры: ${e.message}`);
    return null;
  });
  const bot = new LineOpsBot({ rooms, store, api, lib, renderPng: await pngRenderer(), stickers, botUsername: me.username });
  bot.restore();
  const stopPolling = startPolling(api, async u => {
    // Набор стикеров создаётся от имени первого написавшего, если его ещё нет
    if (stickers && !stickers.ready && u.message?.from && !u.message.from.is_bot) stickers.tryCreate(u.message.from.id);
    await bot.handleUpdate(u);
  });
  console.log(`[lineops] бот Telegram @${me.username} запущен, привязано чатов: ${store.tgLinks().length}`);
  return () => { stopPolling(); bot.stop(); };
}
