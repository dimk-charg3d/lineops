/**
 * Объявление ЧС из меню правой кнопки: вид, зона (весь аэродром, север, юг или круг вокруг
 * точки, где нажали), причина. Пока окно открыто, зона подсвечивается на карте, а здесь видно,
 * сколько людей уйдёт в укрытие и сколько вызовов встанет на паузу.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { CloudLightning, Flame, PackageX, Siren } from 'lucide-react';
import type { EmergencyKind, EmergencyZone, OtoTask, Stand, Worker } from '../types';
import { EMERGENCY_KINDS, EMERGENCY_PRESETS, inEmergencyZone } from '../services/emergency';

const KIND_ICON: Record<EmergencyKind, React.ReactNode> = {
  AIR: <Siren className="w-5 h-5" />,
  FIRE: <Flame className="w-5 h-5" />,
  BOMB: <PackageX className="w-5 h-5" />,
  STORM: <CloudLightning className="w-5 h-5" />
};
const RADII = [150, 300, 500, 1000];
type ZoneKind = EmergencyZone['kind'];

export const EmergencyDialog: React.FC<{
  /** Где нажали правой кнопкой: центр круга */
  point: { x: number; y: number };
  /** Шереметьево: можно выбрать северный или южный комплекс */
  svo: boolean;
  midY: number;
  workers: Worker[];
  tasks: OtoTask[];
  stands: Stand[];
  /** Выбранная зона — для подсветки на карте */
  onZoneChange: (zone: EmergencyZone) => void;
  onConfirm: (kind: EmergencyKind, zone: EmergencyZone, reason: string) => void;
  onCancel: () => void;
}> = ({ point, svo, midY, workers, tasks, stands, onZoneChange, onConfirm, onCancel }) => {
  const [kind, setKind] = useState<EmergencyKind>('AIR');
  const preset = EMERGENCY_PRESETS[kind];
  const [zoneKind, setZoneKind] = useState<ZoneKind>(preset.defaultZone);
  const [radiusM, setRadiusM] = useState(300);
  const [reason, setReason] = useState(preset.reasons[0]);
  const [own, setOwn] = useState('');

  const pickKind = (k: EmergencyKind) => {
    const p = EMERGENCY_PRESETS[k];
    setKind(k);
    setZoneKind(p.defaultZone);
    if (p.radiusM) setRadiusM(p.radiusM);
    setReason(p.reasons[0]);
    setOwn('');
  };

  const zone: EmergencyZone = useMemo(
    () => (zoneKind === 'CIRCLE' ? { kind: 'CIRCLE', x: point.x, y: point.y, radiusM } : { kind: zoneKind }),
    [zoneKind, point.x, point.y, radiusM]
  );
  useEffect(() => { onZoneChange(zone); }, [zone, onZoneChange]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  // Кого и что затронет: те же правила, что у ядра
  const impact = useMemo(() => {
    const inZone = (p: { x: number; y: number }) => inEmergencyZone(zone, p, midY);
    const people = workers.filter(w => !w.offShift && inZone(w)).length;
    const standIn = new Set(stands.filter(inZone).map(s => s.id));
    const byId = new Map(workers.map(w => [w.id, w]));
    const calls = tasks.filter(t => t.status !== 'COMPLETED' && (standIn.has(t.standId) || t.crew.some(m => { const w = byId.get(m.workerId); return !!w && inZone(w); }))).length;
    return { people, calls };
  }, [zone, midY, workers, tasks, stands]);

  const finalReason = own.trim() || reason;
  const zoneBtn = (k: ZoneKind, label: string) => (
    <button key={k} className={`ui-btn ui-btn-sm ${zoneKind === k ? 'ui-btn-active' : ''}`} onClick={() => setZoneKind(k)}>{label}</button>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-end p-4 pointer-events-none" role="dialog" aria-modal="true" aria-label="Объявить ЧС">
      {/* Справа, чтобы зона на карте оставалась видна */}
      <div className="ui-panel w-full max-w-md p-5 space-y-4 pointer-events-auto mt-12" style={{ boxShadow: 'var(--shadow)', borderColor: 'var(--danger)' }}>
        <div>
          <h3 className="text-[16px] font-bold flex items-center gap-2"><Siren className="w-5 h-5" style={{ color: 'var(--danger)' }} /> Объявить ЧС</h3>
          <p className="text-[13px] mt-1" style={{ color: 'var(--text-2)' }}>
            Люди из зоны получат сигнал на телефон и пойдут в ближайшее укрытие. Вызовы в зоне встанут на паузу без штрафа по нормативу до отбоя.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="ui-label">Что случилось</div>
          <div className="grid grid-cols-2 gap-1.5">
            {EMERGENCY_KINDS.map(k => (
              <button
                key={k}
                className={`ui-btn justify-start text-left h-auto py-2 ${kind === k ? 'ui-btn-active' : ''}`}
                style={kind === k ? { borderColor: 'var(--danger)' } : undefined}
                onClick={() => pickKind(k)}
              >
                <span style={{ color: 'var(--danger)' }}>{KIND_ICON[k]}</span>
                <span className="text-[12.5px] leading-tight whitespace-normal">{EMERGENCY_PRESETS[k].label}</span>
              </button>
            ))}
          </div>
          <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>Людям: {preset.action.toLowerCase()}.</div>
        </div>

        <div className="space-y-1.5">
          <div className="ui-label">Где</div>
          <div className="flex flex-wrap gap-1.5">
            {zoneBtn('ALL', 'Весь аэродром')}
            {svo && zoneBtn('NORTH', 'Север')}
            {svo && zoneBtn('SOUTH', 'Юг')}
            {zoneBtn('CIRCLE', 'Вокруг этой точки')}
          </div>
          {zoneKind === 'CIRCLE' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>Радиус</span>
              {RADII.map(r => (
                <button key={r} className={`ui-btn ui-btn-sm ${radiusM === r ? 'ui-btn-active' : ''}`} onClick={() => setRadiusM(r)}>{r} м</button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="ui-label">Причина</div>
          <div className="flex flex-wrap gap-1.5">
            {preset.reasons.map(r => (
              <button key={r} className={`ui-btn ui-btn-sm ${!own.trim() && reason === r ? 'ui-btn-active' : ''}`} onClick={() => { setReason(r); setOwn(''); }}>{r}</button>
            ))}
          </div>
          <input className="ui-input w-full" placeholder="Или своими словами: от кого сигнал, что видно" maxLength={200} value={own} onChange={e => setOwn(e.target.value)} />
        </div>

        <div className="rounded-lg px-3 py-2 text-[13px]" style={{ background: 'var(--danger-soft)' }}>
          В укрытие: <b className="num">{impact.people}</b> чел. · вызовов на паузу: <b className="num">{impact.calls}</b>
        </div>

        <div className="flex justify-end gap-2">
          <button className="ui-btn" onClick={onCancel}>Отмена</button>
          <button className="ui-btn ui-btn-danger" onClick={() => onConfirm(kind, zone, finalReason)}>
            <Siren className="w-4 h-4" /> Объявить ЧС
          </button>
        </div>
      </div>
    </div>
  );
};
