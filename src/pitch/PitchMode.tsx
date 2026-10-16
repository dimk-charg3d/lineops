/**
 * ============================================================================
 * РЕЖИМ «ПРЕЗЕНТАЦИЯ»
 * ----------------------------------------------------------------------------
 * 10 слайдов колоды LineOps XI прямо в приложении: ASCII-логотип, граф
 * перрона, пример маршрута, матрица назначения, контрольные тесты, QR.
 * Слайды рисуются в iframe 1920×1080 (свои стили и шрифт колоды, без влияния
 * на интерфейс) и масштабируются под окно. Источник слайдов — build_xi15.py.
 * На слайде с тестами кнопка «Запустить» считает все контрольные сценарии
 * на реальном ядре здесь же, в браузере.
 * Вход: меню «Ещё» → «Презентация», клавиша P или адрес с ?pitch=1.
 * Управление: ← → пробел, F — на весь экран, Esc — закрыть.
 * ============================================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PITCH_BODY, PITCH_COUNT, PITCH_CSS, PITCH_TESTS_SLIDE } from './slides.generated';
import { runControlTestSuite } from '../services/controlTests';

const W = 1920, H = 1080;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export const PitchMode: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [idx, setIdx] = useState(0);
  const [scale, setScale] = useState(1);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [liveMs, setLiveMs] = useState<number | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);

  const base = useMemo(() => new URL(import.meta.env.BASE_URL, window.location.href).href, []);
  const srcDoc = useMemo(() => {
    const css = PITCH_CSS.split('@@BASE@@').join(base);
    const body = PITCH_BODY.split('@@BASE@@').join(base);
    return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;
  }, [base]);

  const go = useCallback((d: number) => setIdx(i => Math.max(0, Math.min(PITCH_COUNT - 1, i + d))), []);

  // Масштаб сцены под окно
  useEffect(() => {
    const fit = () => {
      const el = box.current;
      if (el) setScale(Math.min(el.clientWidth / W, el.clientHeight / H));
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  // Показываем один слайд из десяти
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!doc || !ready) return;
    doc.querySelectorAll<HTMLElement>('.s').forEach((e, i) => { e.style.display = i === idx ? '' : 'none'; });
  }, [idx, ready]);

  // Клавиши
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') { if (document.fullscreenElement) document.exitFullscreen?.(); else onClose(); }
      else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.code === 'Space' || e.key === 'Enter') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === 'Backspace') { e.preventDefault(); go(-1); }
      else if (e.key === 'Home') setIdx(0);
      else if (e.key === 'End') setIdx(PITCH_COUNT - 1);
      else if (e.key.toLowerCase() === 'f') {
        if (document.fullscreenElement) document.exitFullscreen?.(); else document.documentElement.requestFullscreen?.().catch(() => { /* без полного экрана */ });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [go, onClose]);

  // Живой прогон контрольных тестов на настоящем ядре
  const runLive = () => {
    const term = frame.current?.contentDocument?.getElementById('live-term');
    if (!term || running) return;
    setRunning(true);
    window.setTimeout(() => {
      const r = runControlTestSuite();
      const lines = [`<span class="dim">$ run control tests   # seed ${r.seed}, ядро computeDispatchPlan, в этом браузере</span>`, ''];
      r.scenarios.forEach((s, i) => {
        const mark = s.pass ? '<span class="ok">[ OK ]</span>' : '<span style="color:#ff7a7a">[FAIL]</span>';
        lines.push(`${mark} ${String(i + 1).padStart(2, '0')} ${esc(cut(s.name, 56)).padEnd(57)} <span class="dim">${s.maxPlanMs.toFixed(1).padStart(5)} мс</span>`);
      });
      const ok = r.scenarios.filter(s => s.pass).length;
      lines.push('', `[${'#'.repeat(Math.round((40 * ok) / r.scenarios.length)).padEnd(40)}] <span class="ok">${ok}/${r.scenarios.length}</span>  <span class="dim">всего ${r.totalMs.toFixed(0)} мс</span>`);
      term.innerHTML = lines.join('\n');
      setLiveMs(r.totalMs);
      setRunning(false);
    }, 30);
  };

  return (
    <div className="fixed inset-0 flex flex-col" style={{ zIndex: 10000, background: '#000' }} role="dialog" aria-label="Презентация LineOps">
      <div ref={box} className="relative flex-1 min-h-0 flex items-center justify-center overflow-hidden">
        <div style={{ width: W * scale, height: H * scale, position: 'relative' }}>
          <iframe
            ref={frame}
            title="Слайды LineOps"
            srcDoc={srcDoc}
            width={W}
            height={H}
            onLoad={() => { frame.current?.contentDocument?.fonts?.ready.then(() => setReady(true)); }}
            style={{ border: 0, width: W, height: H, transform: `scale(${scale})`, transformOrigin: '0 0', position: 'absolute', left: 0, top: 0, background: '#07080D' }}
          />
          {/* клик по правой половине — дальше, по левой — назад */}
          <div className="absolute inset-0 flex" style={{ bottom: idx === PITCH_TESTS_SLIDE ? 90 * scale : 0 }}>
            <div className="w-1/3 cursor-w-resize" onClick={() => go(-1)} />
            <div className="flex-1 cursor-e-resize" onClick={() => go(1)} />
          </div>
          {idx === PITCH_TESTS_SLIDE && (
            <div className="absolute left-0 right-0 flex items-center justify-center gap-4" style={{ bottom: 18 * scale }}>
              <button className="ui-btn" onClick={runLive} disabled={running} style={{ fontSize: Math.max(12, 20 * scale), padding: `${8 * scale}px ${20 * scale}px` }}>
                {running ? 'Считаю…' : liveMs === null ? '▶ Запустить 14 сценариев здесь' : '↻ Запустить ещё раз'}
              </button>
              {liveMs !== null && <span className="num" style={{ color: '#9aa6c0', fontSize: Math.max(12, 18 * scale) }}>на этом компьютере: {liveMs.toFixed(0)} мс</span>}
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3 px-4 py-2 text-[12px]" style={{ background: '#07080D', color: '#8d97ad' }}>
        <button className="ui-btn ui-btn-sm" onClick={() => go(-1)} disabled={idx === 0} aria-label="Назад">←</button>
        <span className="num" style={{ minWidth: 48, textAlign: 'center' }}>{idx + 1} / {PITCH_COUNT}</span>
        <button className="ui-btn ui-btn-sm" onClick={() => go(1)} disabled={idx === PITCH_COUNT - 1} aria-label="Дальше">→</button>
        <span className="flex-1 text-center hidden sm:block">← → пробел — листать · F — на весь экран · Esc — закрыть</span>
        <button className="ui-btn ui-btn-sm" onClick={() => (document.fullscreenElement ? document.exitFullscreen?.() : document.documentElement.requestFullscreen?.().catch(() => undefined))}>Экран</button>
        <button className="ui-btn ui-btn-sm" onClick={onClose}>Закрыть</button>
      </div>
    </div>
  );
};
