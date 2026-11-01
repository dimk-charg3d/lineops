/**
 * Борт вне стоянки (services/offStand.ts): фантомная стоянка — пустое место без
 * самолёта, которое мигает. На настоящем аэродроме — силуэт борта в масштабе вдоль
 * рулёжки или полосы, на схеме — плашка стоянки. Подпись — где он: «РД G2», «ВПП 06C/24C».
 * Под подписью — во что он обходится потоку: сколько бортов ждут и потерянные минуты в рублях.
 */
import type { OtoTask, Stand } from '../../types/index';
import type { SceneStand } from '../../services/mapScene';
import { drawStandMarking, haloText } from '../primitives';
import type { Frame } from '../frame';
import type { ObstacleImpact } from '../../services/airTraffic';

/** Фантом в координатах сцены: направление — вдоль рулёжки, силуэт — по типу борта */
/** Перекрывает ли фантом движение — тогда под ним счётчик простоя */
export type PhantomScene = SceneStand & { blocking: boolean };

export function phantomScene(p: Stand, pctToLogical: (x: number, y: number) => { x: number; y: number }): PhantomScene {
  const at = pctToLogical(p.x, p.y);
  return { id: p.id, label: p.label, aircraftType: p.aircraftType, x: at.x, y: at.y, w: 46, h: 30, k: 1, heading: p.offStand?.heading ?? 0, lead: [], blocking: p.offStand?.zone === 'RUNWAY' || p.offStand?.zone === 'TAXIWAY' };
}

export function drawPhantoms(f: Frame, phantoms: PhantomScene[], o: { tasks: OtoTask[]; selectedStandId: string | null; impact?: ObstacleImpact | null; rubPerMin?: number }) {
  if (phantoms.length === 0) return;
  const { ctx, T, C, scene, zs, now, dashOffset } = f;
  // Мигание: плавно от бледного к яркому раз в секунду
  const blink = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(now / 160));
  const impact = impactText(o.impact, o.rubPerMin ?? 0);
  for (const s of phantoms) {
    const task = o.tasks.find(t => t.standId === s.id && t.status !== 'COMPLETED');
    const color = !task || task.priority === 'AOG' ? C.aog : task.status === 'WORKING' ? C.working : C.transit;
    const selected = o.selectedStandId === s.id;
    ctx.save();
    if (scene.marked) {
      // Пустое место: силуэт борта без заливки, мигает
      ctx.globalAlpha = blink;
      drawStandMarking(ctx, s, zs, { lead: color, ghostFill: `${color}26`, ghostStroke: color });
      ctx.globalAlpha = 1;
      // Кольцо внимания вокруг места
      const r = Math.max(14, 22 / Math.max(0.6, zs * 0.6));
      ctx.strokeStyle = selected ? T.selected : color;
      ctx.lineWidth = Math.max(0.8, 1.6 / zs);
      ctx.setLineDash([4 / zs + 2, 3 / zs + 2]);
      ctx.lineDashOffset = dashOffset;
      ctx.globalAlpha = 0.5 + 0.5 * blink;
      ctx.beginPath();
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      const fs = Math.max(4, 10 / Math.max(0.8, zs * 0.8));
      ctx.font = `700 ${fs}px "Montserrat Alternates", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      haloText(ctx, s.label, s.x, s.y - r - 2, color, T.bg, Math.max(1.5, 3 / zs));
      if (impact && s.blocking) {
        ctx.font = `600 ${fs * 0.85}px "Montserrat Alternates", sans-serif`;
        ctx.textBaseline = 'top';
        haloText(ctx, impact, s.x, s.y + r + 2, color, T.bg, Math.max(1.5, 3 / zs));
      }
    } else {
      // Схема: пустая плашка стоянки с мигающей рамкой
      const x = s.x - s.w / 2, y = s.y - s.h / 2;
      ctx.fillStyle = T.standBg;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.roundRect(x, y, s.w, s.h, 5);
      ctx.fill();
      ctx.globalAlpha = blink;
      ctx.strokeStyle = selected ? T.selected : color;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.lineDashOffset = dashOffset;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.font = '700 11px "Montserrat Alternates", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = color;
      ctx.fillText(s.label, s.x, s.y);
    }
    ctx.restore();
  }
}

/** «ждут 3 борта · простой 4 мин · ≈ 12 тыс. ₽»: простой — сумма ожидания всех бортов в очереди (время модели потока) */
function impactText(impact: ObstacleImpact | null | undefined, rubPerMin: number): string | null {
  if (!impact || (impact.waiting === 0 && impact.delaySec < 30)) return null;
  const min = impact.delaySec / 60;
  const rub = min * rubPerMin;
  const money = rub >= 1e6 ? `${(rub / 1e6).toFixed(1).replace('.', ',')} млн ₽` : `${Math.round(rub / 1000)} тыс. ₽`;
  const n = impact.waiting;
  const planes = n % 10 === 1 && n % 100 !== 11 ? 'борт' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'борта' : 'бортов';
  const parts = n > 0 ? [`ждут ${n} ${planes}`] : [];
  if (min >= 1) parts.push(`простой ${Math.round(min)} мин`);
  if (rub >= 1000) parts.push(`≈ ${money}`);
  return parts.join(' · ') || null;
}
