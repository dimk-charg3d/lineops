/**
 * Склады ЗИП и шаттлы на карте. Склады подписаны всегда: понятно, откуда едет деталь.
 * У работающего шаттла подпись «что → куда», путь пунктиром; погрузка — кольцо хода, а не мигание.
 * Положение сглажено так же, как у сотрудников: сообщения сервера приходят неровно.
 */
import { courierPhase, partShortName, type Courier } from '../../services/partsLogistics';
import { haloText } from '../primitives';
import { facilityScale, type Frame } from '../frame';

type Point = { x: number; y: number };
/** Дальше этого (% карты) маркер не догоняет, а сразу встаёт на место: сервер перезапустил смену */
const SNAP_PCT = 8;

/** Сглаженное положение шаттлов: то же затухание, что у сотрудников */
export function smoothCouriers(couriers: Courier[], smooth: Map<string, Point>, dtSec: number): Courier[] {
  const k = 1 - Math.exp(-dtSec * 8);
  const alive = new Set<string>();
  const out = couriers.map(c => {
    alive.add(c.id);
    const prev = smooth.get(c.id);
    const pos = prev && c.status !== 'IDLE' && Math.hypot(c.x - prev.x, c.y - prev.y) < SNAP_PCT
      ? { x: prev.x + (c.x - prev.x) * k, y: prev.y + (c.y - prev.y) * k }
      : { x: c.x, y: c.y };
    smooth.set(c.id, pos);
    return { ...c, ...pos };
  });
  for (const id of smooth.keys()) if (!alive.has(id)) smooth.delete(id);
  return out;
}

/** Подпись склада рядом с его базой на карте */
export function drawPartsStores(f: Frame, couriers: Courier[]) {
  if (couriers.length === 0) return;
  const { ctx, T, C, scene, mk } = f;
  const facK = facilityScale(scene);
  // Клиент смены не знает окружения ядра: склады берутся из самих шаттлов, это верно на любой схеме
  for (const storeId of new Set(couriers.map(c => c.storeId))) {
    const store = { id: storeId };
    const fac = scene.facilities.find(x => x.id === store.id);
    if (!fac) continue;
    const idle = couriers.filter(c => c.storeId === store.id && c.status === 'IDLE').length;
    ctx.save();
    ctx.translate(fac.x, fac.y + (fac.h / 2) * facK + 4 * mk);
    const s = mk * 0.42;
    ctx.scale(s, s);
    ctx.font = '600 7px "Montserrat Alternates", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    haloText(ctx, `${idle} шаттл${idle === 1 ? '' : idle < 5 ? 'а' : 'ов'}`, 0, 0, C.parts, T.facilityBg);
    ctx.restore();
  }
}

export function drawCouriers(f: Frame, couriers: Courier[]) {
  const { ctx, T, C, zs, mk, dashOffset, pctToLogical } = f;
  for (const c of couriers) {
    if (c.status === 'IDLE') continue;
    const phase = courierPhase(c);
    const pos = pctToLogical(c.x, c.y);
    ctx.save();
    if (c.status === 'DELIVERING' && c.pathWaypoints && c.pathWaypoints.length > 1) {
      const rest = [{ x: c.x, y: c.y }, ...c.pathWaypoints.slice((c.currentSegmentIndex ?? 0) + 1)];
      ctx.beginPath();
      rest.forEach((p, i) => { const q = pctToLogical(p.x, p.y); if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y); });
      ctx.strokeStyle = C.parts;
      ctx.lineWidth = 2.2 / zs;
      ctx.setLineDash([6 / zs, 5 / zs]);
      ctx.lineDashOffset = dashOffset;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.translate(pos.x, pos.y);
    ctx.scale(mk, mk);
    const busy = c.status === 'DELIVERING';
    if (phase === 'LOADING') {
      // Кольцо заполняется по ходу погрузки
      const total = Math.max(1, c.loadTotalSec ?? 60);
      const done = 1 - Math.min(1, (c.loadSecRemaining ?? 0) / total);
      ctx.beginPath();
      ctx.arc(0, 0, 15, -Math.PI / 2, -Math.PI / 2 + done * Math.PI * 2);
      ctx.strokeStyle = C.parts;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    if (c.status === 'RETURNING') ctx.globalAlpha = 0.6;
    ctx.fillStyle = busy ? C.parts : T.facilityBg;
    ctx.strokeStyle = C.parts;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(-11, -8, 22, 16, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = busy ? '#1f0a24' : C.parts;
    ctx.font = 'bold 8px "Montserrat Alternates", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ЗИП', 0, 0.5);
    if (busy && c.cargo) {
      const verb = phase === 'TO_STORE' ? 'за ' : phase === 'LOADING' ? 'грузит ' : '';
      ctx.font = 'bold 9px "Montserrat Alternates", sans-serif';
      haloText(ctx, `${verb}${partShortName(c.cargo.partName)} → ${c.cargo.standLabel}`, 0, -16, C.parts, T.facilityBg);
    }
    ctx.restore();
  }
}
