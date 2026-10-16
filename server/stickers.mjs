/**
 * Свой стикерпак LineOps в Telegram: видеостикеры из server/stickers/*.webm
 * (собираются scripts/stickers/build.mjs) загружаются набором
 * «lineops_by_<бот>». Telegram требует владельца набора — пользователя,
 * который писал боту: им становится LINEOPS_TELEGRAM_OWNER или первый
 * написавший. file_id стикеров хранятся в базе (meta).
 */
import { readFileSync, existsSync } from 'node:fs';

/** Ключ → эмодзи; порядок = порядок в наборе */
export const STICKERS = [
  ['hello', '👋'],
  ['call', '🔔'],
  ['aog', '🚨'],
  ['go', '🚐'],
  ['work', '🛠'],
  ['done', '✅'],
  ['cancel', '❌'],
  ['late', '⏰']
];
/** Меняется при перерисовке стикеров — тогда набор пересоздаётся под новым именем */
export const STICKER_VERSION = 2;

const dir = new URL('./stickers/', import.meta.url);

export async function ensureStickerSet({ api, store, botUsername, ownerId = process.env.LINEOPS_TELEGRAM_OWNER }) {
  const name = `lineops_v${STICKER_VERSION}_by_${botUsername}`;
  const ids = new Map();
  let creating = null;

  const load = async () => {
    const set = await api.call('getStickerSet', { name });
    set.stickers.forEach((s, i) => { if (STICKERS[i]) ids.set(STICKERS[i][0], s.file_id); });
    store.setMeta('tg_sticker_set', name);
    // Прежние версии набора (до обновления фирменного стиля) бот создал сам — убирает за собой
    for (let v = 1; v < STICKER_VERSION; v++) {
      await api.call('deleteStickerSet', { name: `lineops_v${v}_by_${botUsername}` }).catch(() => {});
    }
    return true;
  };

  const create = async userId => {
    const files = {};
    const stickers = [];
    STICKERS.forEach(([key, emoji], i) => {
      const url = new URL(`${key}.webm`, dir);
      if (!existsSync(url)) return;
      files[`s${i}`] = { data: readFileSync(url), filename: `${key}.webm`, type: 'video/webm' };
      stickers.push({ sticker: `attach://s${i}`, format: 'video', emoji_list: [emoji] });
    });
    await api.call('createNewStickerSet', { user_id: userId, name, title: 'LineOps', stickers }, files);
    await load();
    console.log(`[bot] стикерпак создан: https://t.me/addstickers/${name}`);
  };

  const holder = {
    name,
    ready: false,
    get: key => ids.get(key) ?? null,
    /** Создать набор от имени пользователя (один раз) */
    tryCreate(userId) {
      if (holder.ready || creating) return creating;
      creating = create(userId)
        .then(() => { holder.ready = true; })
        .catch(e => { console.warn(`[bot] стикерпак не создан: ${e.message}`); })
        .finally(() => { creating = null; });
      return creating;
    }
  };

  try {
    await load();
    holder.ready = true;
  } catch {
    if (ownerId) await holder.tryCreate(Number(ownerId));
  }
  return holder;
}
