/**
 * Открытая вкладка сама не узнаёт, что сайт обновили: она продолжает работать
 * со старым бандлом. Раз в минуту приложение запрашивает index.html (мимо
 * кэша) и сравнивает имя своей сборки с опубликованной. Разошлись — пора
 * перезагрузиться.
 */
import { useEffect, useState } from 'react';

const BUNDLE_RE = /assets\/index-[A-Za-z0-9_-]+\.js/;

/** Имя бандла, с которым загружена эта страница */
export function currentBundle(doc: Document = document): string | null {
  const el = [...doc.querySelectorAll('script[src]')].find(s => BUNDLE_RE.test(s.getAttribute('src') || ''));
  return el ? (el.getAttribute('src') || '').match(BUNDLE_RE)?.[0] ?? null : null;
}

/** Имя бандла из текста index.html */
export function bundleFromHtml(html: string): string | null {
  return html.match(BUNDLE_RE)?.[0] ?? null;
}

export function useNewBuild(intervalMs = 60_000): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const mine = currentBundle();
    if (!mine) return;
    let alive = true;
    const check = async () => {
      try {
        const res = await fetch(new URL('./index.html', document.baseURI).toString(), { cache: 'no-store' });
        if (!res.ok) return;
        const published = bundleFromHtml(await res.text());
        if (alive && published && published !== mine) setStale(true);
      } catch { /* нет сети — проверим позже */ }
    };
    const t = window.setInterval(check, intervalMs);
    const onFocus = () => { void check(); };
    window.addEventListener('focus', onFocus);
    return () => { alive = false; window.clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [intervalMs]);
  return stale;
}
