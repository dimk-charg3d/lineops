/**
 * Подложка под живой картой: кнопка слева сверху рядом с ограничениями и готовностью.
 * Нет подложки — кнопка открывает выбор картинки. Есть — окно: тумблер «показывать»,
 * прозрачность, подгонка (сдвиг, масштаб, поворот; с Shift — точно), «по границам схемы»,
 * замена и удаление. Подложка — вид рабочего места: хранится в браузере, на сервер не уходит.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ImagePlus, Layers, Maximize2, Minimize2, RotateCcw, RotateCw, Trash2, Undo2
} from 'lucide-react';
import { NO_FIT, nudge, prepareUnderlayImage, type MapUnderlay } from '../services/mapUnderlay';

type Nudge = Parameters<typeof nudge>[1];

export const UnderlayControl: React.FC<{
  underlay: MapUnderlay | null;
  onChange: (next: MapUnderlay | null) => void;
  /** Сообщение диспетчеру (не поместилось в хранилище, не картинка) */
  notify: (message: string) => void;
}> = ({ underlay, onChange, notify }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown, true); };
  }, [open]);

  const pick = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    setBusy(true);
    const r = await prepareUnderlayImage(file);
    setBusy(false);
    if ('error' in r) { notify(r.error); return; }
    onChange({ ...r, name: file.name, visible: true, opacity: underlay?.opacity ?? 0.5, fit: NO_FIT });
    setOpen(true);
  };

  const move = (what: Nudge) => (e: React.MouseEvent) => underlay && onChange({ ...underlay, fit: nudge(underlay.fit, what, e.shiftKey) });
  const on = !!underlay?.visible;
  const f = underlay?.fit;
  const fitted = !f || (f.dx === 0 && f.dy === 0 && f.scale === 1 && f.rotation === 0);
  const btn = 'ui-btn ui-btn-sm ui-btn-icon';
  const sq = { width: 28, height: 28 };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={`ui-btn ui-btn-icon ${open || on ? 'ui-btn-active' : ''}`}
        style={{ boxShadow: 'var(--shadow)' }}
        title={underlay ? (on ? 'Подложка показана' : 'Подложка скрыта') : 'Подложка: картинка под картой (схема, план, снимок)'}
        aria-label="Подложка"
        aria-expanded={open}
        disabled={busy}
        onClick={() => (underlay ? setOpen(v => !v) : fileRef.current?.click())}
      >
        <Layers className="w-4 h-4" style={on ? { color: 'var(--accent)' } : undefined} />
      </button>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,.pdf,application/pdf" className="hidden" onChange={e => void pick(e.target.files?.[0])} />

      {open && underlay && (
        <div className="ui-panel absolute top-full left-0 mt-2 w-[280px] p-2.5 space-y-2.5" style={{ boxShadow: 'var(--shadow)' }}>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="ui-label">Подложка</div>
              <div className="text-[12px] truncate" style={{ color: 'var(--text-3)' }} title={underlay.name}>{underlay.name}</div>
            </div>
            <label className="flex items-center gap-1.5 text-[12.5px] cursor-pointer shrink-0">
              <input type="checkbox" checked={on} onChange={e => onChange({ ...underlay, visible: e.target.checked })} />
              показывать
            </label>
          </div>

          <label className={`block ${on ? '' : 'opacity-50'}`}>
            <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>Прозрачность · {Math.round(underlay.opacity * 100)}%</span>
            <input type="range" min="0.1" max="1" step="0.05" value={underlay.opacity} disabled={!on} className="w-full"
              onChange={e => onChange({ ...underlay, opacity: Number(e.target.value) })} aria-label="Прозрачность подложки" />
          </label>

          <div className={on ? '' : 'opacity-50 pointer-events-none'}>
            <div className="text-[12px] mb-1" style={{ color: 'var(--text-3)' }}>Подгонка · с Shift — точно</div>
            <div className="flex items-center gap-2">
              <div className="grid grid-cols-3 gap-1" style={{ width: 92 }}>
                <span />
                <button className={btn} style={sq} onClick={move('up')} title="Выше" aria-label="Сдвинуть выше"><ArrowUp className="w-3.5 h-3.5" /></button>
                <span />
                <button className={btn} style={sq} onClick={move('left')} title="Левее" aria-label="Сдвинуть левее"><ArrowLeft className="w-3.5 h-3.5" /></button>
                <button className={btn} style={sq} onClick={() => onChange({ ...underlay, fit: NO_FIT })} disabled={fitted} title="По границам схемы" aria-label="Вписать по границам схемы"><Undo2 className="w-3.5 h-3.5" /></button>
                <button className={btn} style={sq} onClick={move('right')} title="Правее" aria-label="Сдвинуть правее"><ArrowRight className="w-3.5 h-3.5" /></button>
                <span />
                <button className={btn} style={sq} onClick={move('down')} title="Ниже" aria-label="Сдвинуть ниже"><ArrowDown className="w-3.5 h-3.5" /></button>
                <span />
              </div>
              <div className="grid grid-cols-2 gap-1">
                <button className={btn} style={sq} onClick={move('bigger')} title="Крупнее" aria-label="Крупнее"><Maximize2 className="w-3.5 h-3.5" /></button>
                <button className={btn} style={sq} onClick={move('smaller')} title="Мельче" aria-label="Мельче"><Minimize2 className="w-3.5 h-3.5" /></button>
                <button className={btn} style={sq} onClick={move('ccw')} title="Повернуть против часовой" aria-label="Повернуть против часовой"><RotateCcw className="w-3.5 h-3.5" /></button>
                <button className={btn} style={sq} onClick={move('cw')} title="Повернуть по часовой" aria-label="Повернуть по часовой"><RotateCw className="w-3.5 h-3.5" /></button>
              </div>
              <div className="num text-[11.5px] leading-snug flex-1 text-right" style={{ color: 'var(--text-3)' }}>
                ×{underlay.fit.scale.toFixed(2)}<br />{underlay.fit.rotation.toFixed(1)}°
              </div>
            </div>
          </div>

          <div className="flex gap-1.5 pt-0.5">
            <button className="ui-btn ui-btn-sm flex-1" onClick={() => fileRef.current?.click()} disabled={busy}><ImagePlus className="w-3.5 h-3.5" /> Заменить</button>
            <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => { onChange(null); setOpen(false); }} title="Убрать подложку"><Trash2 className="w-3.5 h-3.5" /> Убрать</button>
          </div>
          <div className="text-[11.5px] leading-snug" style={{ color: 'var(--text-3)' }}>
            Лежит под дорогами и стоянками и двигается вместе с картой. Хранится в этом браузере, на сервер не уходит.
          </div>
        </div>
      )}
    </div>
  );
};
