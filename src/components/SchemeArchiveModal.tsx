/**
 * ============================================================================
 * АРХИВ СХЕМ ПОЛИГОНА (SCHEME ARCHIVE MODAL)
 * ----------------------------------------------------------------------------
 * Все схемы, которые применялись в приложении: нарисованные в редакторе,
 * аэропорты из OpenStreetMap, загруженные из файла. У каждой
 * миниатюра, число стоянок и версия. Открыть можно любую, в том числе прежнюю
 * версию правленой схемы. Схема, открытая последней, при запуске приложения
 * открывается по умолчанию. Хранение и правила — services/schemeArchive.
 * ============================================================================
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, FolderOpen, Pin, PinOff, Trash2, Download, Upload, Pencil, Check } from 'lucide-react';
import type { AirfieldLayout } from '../services/airfieldLayout';
import { schemeArchive, SCHEME_KIND_LABEL, layoutThumb, pluralRu, type SchemeMeta, type Thumb } from '../services/schemeArchive';

interface Props {
  onClose: () => void;
  /** Открыть схему: приложение переключается на неё */
  onOpen: (layout: AirfieldLayout, meta: SchemeMeta) => void;
  /** Схема, которая открыта сейчас (подсвечивается в списке) */
  activeHash?: string;
}

const when = (t: number) => new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} КБ` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`);

const ThumbView: React.FC<{ t: Thumb | null }> = ({ t }) => (
  <svg viewBox="0 0 100 70" className="w-24 h-[67px] shrink-0 rounded-md" style={{ background: 'var(--surface-3)' }} aria-hidden>
    {t?.lines.map((l, i) => <line key={i} x1={l[0]} y1={l[1]} x2={l[2]} y2={l[3]} stroke="var(--border-strong)" strokeWidth="0.5" />)}
    {t?.dots.map((d, i) => <circle key={i} cx={d[0]} cy={d[1]} r="1.1" fill="var(--accent)" />)}
  </svg>
);

export const SchemeArchiveModal: React.FC<Props> = ({ onClose, onOpen, activeHash }) => {
  const [items, setItems] = useState<SchemeMeta[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, Thumb>>({});
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const archive = schemeArchive();
  const lastId = archive.getLast().mode === 'CUSTOM' ? (archive.getLast() as { id: string }).id : null;

  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => {
      isMountedRef.current = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const refresh = useCallback(async () => {
    const list = await archive.list();
    if (!isMountedRef.current) return;
    setItems(list);
    // Миниатюры строятся по одной, чтобы список появлялся сразу
    for (const m of list) {
      const layout = await archive.peek(m.id);
      if (!isMountedRef.current) return;
      if (layout) setThumbs(prev => (prev[m.id] ? prev : { ...prev, [m.id]: layoutThumb(layout) }));
    }
  }, [archive]);

  useEffect(() => { void refresh(); }, [refresh]);

  const open = async (m: SchemeMeta) => {
    const r = await archive.open(m.id);
    if (!r) { setNotice('Схема не найдена в архиве'); return; }
    onOpen(r.layout, r.meta);
  };

  const exportOne = async (m: SchemeMeta) => {
    const json = await archive.exportJson(m.id);
    if (!json) return;
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${m.name.replace(/[^\wа-яА-ЯёЁ.-]+/g, '_')}-v${m.version}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importFile = async (file: File) => {
    const r = await archive.importJson(await file.text(), file.name.replace(/\.json$/i, ''));
    if (r.ok) { setNotice(`Схема «${r.meta.name}» добавлена в архив`); await refresh(); } else setNotice(r.error);
  };

  const names = new Map<string, number>();
  (items ?? []).forEach(m => names.set(m.lineage, (names.get(m.lineage) ?? 0) + 1));
  const total = (items ?? []).reduce((s, m) => s + m.bytes, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true" aria-label="Схемы полигона" onClick={onClose}>
      <div className="ui-panel w-full max-w-2xl max-h-[92vh] flex flex-col" onClick={ev => ev.stopPropagation()}>
        <div className="p-4 sm:p-5 flex items-start justify-between gap-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <h3 className="text-[16px] font-bold">Схемы полигона</h3>
            <p className="text-[13px] mt-0.5" style={{ color: 'var(--text-3)' }}>
              Каждая применённая схема сохраняется с версией. Открытая последней открывается при запуске приложения.
            </p>
          </div>
          <button type="button" className="ui-btn ui-btn-icon shrink-0" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-4 sm:px-5 py-2.5 flex flex-wrap items-center gap-2 border-b text-[13px]" style={{ borderColor: 'var(--border)' }}>
          <span>Схем в архиве <b className="num">{items?.length ?? '…'}</b></span>
          {items && items.length > 0 && <span style={{ color: 'var(--text-3)' }}>· {mb(total)}</span>}
          <span className="flex-1" />
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
          <button className="ui-btn ui-btn-sm" onClick={() => fileRef.current?.click()}><Upload className="w-3.5 h-3.5" /> Загрузить файл</button>
        </div>
        {notice && <div className="px-4 sm:px-5 py-2 text-[12.5px]" style={{ color: 'var(--text-2)', background: 'var(--surface-2)' }} role="status">{notice}</div>}

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {items === null ? (
            <div className="p-6 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>Загрузка архива…</div>
          ) : items.length === 0 ? (
            <div className="p-6 text-center text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
              Архив пуст. Схема появится здесь, когда вы примените её в редакторе, или загрузите аэропорт.
            </div>
          ) : items.map(m => {
            const isActive = !!activeHash && m.hash === activeHash;
            return (
              <div key={m.id} className="ui-card p-2.5 flex gap-3" style={{ borderColor: isActive ? 'var(--accent)' : undefined }}>
                <ThumbView t={thumbs[m.id] ?? null} />
                <div className="min-w-0 flex-1">
                  {renaming?.id === m.id ? (
                    <form className="flex gap-1.5" onSubmit={e => { e.preventDefault(); void archive.rename(m.id, renaming.text).then(() => { setRenaming(null); return refresh(); }); }}>
                      <input className="ui-input" autoFocus value={renaming.text} maxLength={60} onChange={e => setRenaming({ id: m.id, text: e.target.value })} />
                      <button type="submit" className="ui-btn ui-btn-sm ui-btn-icon" aria-label="Сохранить название"><Check className="w-3.5 h-3.5" /></button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[14px] font-semibold truncate">{m.name}</span>
                      {(names.get(m.lineage) ?? 1) > 1 && <span className="ui-tag num">v{m.version}</span>}
                      {m.pinned && <span className="ui-tag">закреплена</span>}
                      {isActive && <span className="ui-tag ui-tag-ok">открыта сейчас</span>}
                      {m.id === lastId && !isActive && <span className="ui-tag ui-tag-accent" title="Эта схема откроется при запуске">по умолчанию</span>}
                    </div>
                  )}
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                    {SCHEME_KIND_LABEL[m.kind] ?? SCHEME_KIND_LABEL.CUSTOM} · <span className="num">{m.stats.stands}</span> {pluralRu(m.stats.stands, 'стоянка', 'стоянки', 'стоянок')} · {m.stats.bases} {pluralRu(m.stats.bases, 'база', 'базы', 'баз')} · {when(m.lastUsedAt)} · {mb(m.bytes)}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <button className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => void open(m)}><FolderOpen className="w-3.5 h-3.5" /> Открыть</button>
                    <button className="ui-btn ui-btn-sm ui-btn-icon" onClick={() => setRenaming({ id: m.id, text: m.name })} aria-label="Переименовать" title="Переименовать"><Pencil className="w-3.5 h-3.5" /></button>
                    <button className="ui-btn ui-btn-sm ui-btn-icon" onClick={() => void archive.pin(m.id, !m.pinned).then(refresh)} aria-label={m.pinned ? 'Открепить' : 'Закрепить'} title={m.pinned ? 'Открепить: схему можно будет вытеснить' : 'Закрепить: не вытесняется лимитами архива'}>
                      {m.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                    </button>
                    <button className="ui-btn ui-btn-sm ui-btn-icon" onClick={() => void exportOne(m)} aria-label="Скачать файл" title="Скачать .json"><Download className="w-3.5 h-3.5" /></button>
                    <span className="flex-1" />
                    <button className="ui-btn ui-btn-sm ui-btn-icon ui-btn-danger" onClick={() => void archive.remove(m.id).then(refresh)} aria-label="Удалить из архива" title="Удалить из архива"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default SchemeArchiveModal;
