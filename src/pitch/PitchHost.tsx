import React, { useEffect, useState } from 'react';

/** Держатель режима: слушает «P», событие из меню и ?pitch=1; сам слайды грузит лениво */
const Lazy = React.lazy(() => import('./PitchMode').then(m => ({ default: m.PitchMode })));

export const PitchHost: React.FC = () => {
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get('pitch') === '1');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== 'p') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      setOpen(v => !v);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('lineops:pitch', onOpen);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('lineops:pitch', onOpen); };
  }, []);
  if (!open) return null;
  return <React.Suspense fallback={null}><Lazy onClose={() => setOpen(false)} /></React.Suspense>;
};
