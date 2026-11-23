/** Стоянки: состояние по вызовам и слою готовности, разметка настоящего аэродрома и плашки схемы */
import { OtoTask } from '../../types/index';
import type { StandCoverageResult } from '../../services/coverage';
import type { StatusColors } from '../../constants/mapPalette';
import { aircraftSpec } from '../../services/aircraftSprite';
import { Rect, rectOf, rectsOverlap, SceneStand, shortAircraft, SVO_UNITS_PER_M } from '../../services/mapScene';
import { drawStandMarking, haloText } from '../primitives';
import { COVERAGE_COLORS } from '../theme';
import type { Frame } from '../frame';

export type StandState = (s: SceneStand) => { task: OtoTask | undefined; stateColor: string | null; coverColor: string | null };

/**
 * Вызовы по стоянкам — один проход за кадр, а не перебор всех вызовов для каждой стоянки.
 * Вызов в очереди тоже виден на карте (жёлтым), но назначенный важнее; среди равных — AOG.
 */
export function standStates(tasks: OtoTask[], C: StatusColors, coverages: StandCoverageResult[] | null, realNow: number): StandState {
  const rankTask = (t: OtoTask) => (t.status === 'QUEUED' ? 2 : 0) + (t.priority === 'AOG' ? 0 : 1);
  const taskByStand = new Map<string, OtoTask>();
  const doneAt = new Set<string>();
  for (const t of tasks) {
    if (t.status === 'DISPATCHED' || t.status === 'WORKING' || t.status === 'QUEUED') {
      const cur = taskByStand.get(t.standId);
      if (!cur || rankTask(t) < rankTask(cur)) taskByStand.set(t.standId, t);
    } else if (t.status === 'COMPLETED' && (t as any).completedAtMs && realNow - (t as any).completedAtMs < 5000) {
      doneAt.add(t.standId);
    }
  }
  const coverByStand = coverages ? new Map(coverages.map(c => [c.stand.id, c])) : null;
  /** Состояние стоянки: самый срочный вызов, недавнее завершение, цвет слоя готовности */
  const standState = (s: SceneStand) => {
    const task = taskByStand.get(s.id);
    const stateColor = task
      ? (task.priority === 'AOG' ? C.aog : task.status === 'QUEUED' ? C.awaiting : task.status === 'WORKING' ? C.working : C.transit)
      : doneAt.has(s.id) ? C.free : null;
    let coverColor: string | null = null;
    if (!stateColor && coverByStand) {
      const cov = coverByStand.get(s.id);
      if (cov) coverColor = cov.status === 'ok' ? COVERAGE_COLORS.ok : cov.status === 'warning' ? COVERAGE_COLORS.warning : COVERAGE_COLORS.danger;
    }
    return { task, stateColor, coverColor };
  };
  return standState;
}

/**
 * Стоянки настоящего аэродрома: в масштабе, как разметка на перроне.
 * 'ground' — линия заруливания, стоп-линия, бледный силуэт места, кольцо вызова (под бортами);
 * 'labels' — номера: у стоянок с вызовом, выбранной и наведённой — всегда и читаемого размера,
 * у остальных — когда приближение позволяет прочесть.
 */
export function drawMarkedStands(f: Frame, pass: 'ground' | 'labels', o: { standState: StandState; selectedStandId: string | null; hoveredNodeId: string | null; hasAircraft: (standId: string) => boolean }) {
  const { ctx, T, scene, zs, now, inView } = f;
  const { standState, selectedStandId, hoveredNodeId } = o;
  const smallLabels = 4.2 * zs >= 6.5;
  // мелкие номера не налезают друг на друга: номер из OSM важнее безымянного «М…», лишний не рисуется
  const taken: Rect[] = [];
  const order = pass === 'labels' && smallLabels
    ? [...scene.stands].sort((a, b) => Number(/^М\d/.test(a.label)) - Number(/^М\d/.test(b.label)))
    : scene.stands;
  for (const s of order) {
    if (s.heading === undefined || !inView(s.x, s.y, 40)) continue;
    const { task, stateColor, coverColor } = standState(s);
    const isSelected = selectedStandId === s.id;
    const isHovered = hoveredNodeId === s.id;
    const important = !!task || isSelected || isHovered;
    // обычная стоянка уже нарисована в неподвижном слое: в кадре её не трогаем
    if (pass === 'ground' ? !important && !coverColor : !important && !smallLabels) continue;
    const spec = aircraftSpec(s.aircraftType, SVO_UNITS_PER_M);
    const cos = Math.cos(s.heading), sin = Math.sin(s.heading);
    ctx.save();
    if (pass === 'ground') {
      // обычная разметка уже в неподвижном слое; поверх — только стоянки с вызовом, выбранная,
      // наведённая и окрашенные слоем готовности.
      // Стоянка с вызовом: мягкий ореол и аккуратный кружок цвета вызова без наложения на соседние стоянки
      if (task) {
        const rr = Math.max(spec.span * 0.44 + 0.8, 6.5 / zs);
        const glow = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, rr);
        glow.addColorStop(0, `${stateColor}66`);
        glow.addColorStop(0.6, `${stateColor}24`);
        glow.addColorStop(1, `${stateColor}00`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(s.x, s.y, rr, 0, Math.PI * 2);
        ctx.fill();
        const core = Math.max(spec.span * 0.16, 3.2 / zs);
        ctx.fillStyle = stateColor!;
        ctx.strokeStyle = T.halo;
        ctx.lineWidth = 1.2 / zs;
        ctx.beginPath();
        ctx.arc(s.x, s.y, core, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      if (!task && (important || coverColor)) {
        drawStandMarking(ctx, s, zs, {
          lead: stateColor ?? (isSelected ? T.selected : isHovered ? T.standBorderHover : T.standLead),
          leadWidth: task ? 2.4 : important ? 1.6 : 1,
          ghostFill: stateColor ? `${stateColor}66` : coverColor ? `${coverColor}38` : T.ghostFill,
          ghostStroke: stateColor ?? (isSelected ? T.selected : isHovered ? T.standBorderHover : coverColor ?? T.ghostStroke),
          ghost: !task && !o.hasAircraft(s.id)
        });
      }
      // кольцо вызова: компактное, чтобы соседние стоянки не перекрывали друг друга
      if (task || isSelected) {
        const r = Math.max(spec.span * 0.44 + 0.8, 6.5 / zs);
        ctx.strokeStyle = isSelected && !task ? T.selected : stateColor!;
        if (task) {
          const k = (now % 1600) / 1600;
          ctx.globalAlpha = 0.6 * (1 - k);
          ctx.lineWidth = 1.6 / zs;
          ctx.beginPath();
          ctx.arc(s.x, s.y, r * (1 + k * 0.5), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 0.95;
        ctx.lineWidth = 1.8 / zs;
        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.stroke();
        if (task && task.status === 'WORKING') {
          const ratio = Math.min(1, Math.max(0, (task.elapsedWorkSec || 0) / (task.targetWorkSec || 40)));
          ctx.globalAlpha = 1;
          ctx.lineWidth = 2.0 / zs;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(s.x, s.y, r + 2.0 / zs, -Math.PI / 2, -Math.PI / 2 + Math.max(0.05, ratio) * Math.PI * 2);
          ctx.stroke();
        }
      }
    } else {
      // номер — за хвостом борта, строго на оси стоянки
      const back = spec.length / 2 + 1.8;
      const lx = s.x - cos * back, ly = s.y - sin * back;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (important) {
        const fs = 8.5 / zs;
        ctx.font = `700 ${fs}px "Montserrat Alternates", sans-serif`;
        const tw = ctx.measureText(s.label).width;
        let boxY = ly;
        const bw = tw + 6 / zs;
        const bh = fs * 1.4;
        let box = { x: lx - bw / 2, y: boxY - bh / 2, w: bw, h: bh };
        if (taken.some(r => rectsOverlap(r, box, 1 / zs))) {
          boxY += bh + 2 / zs;
          box = { x: lx - bw / 2, y: boxY - bh / 2, w: bw, h: bh };
        }
        taken.push(box);
        const bg = stateColor ?? (isSelected ? T.selected : T.badgeBg);
        ctx.fillStyle = bg;
        ctx.strokeStyle = stateColor ?? T.standBorderHover;
        ctx.lineWidth = 0.9 / zs;
        ctx.beginPath();
        ctx.roundRect(box.x, box.y, box.w, box.h, 3 / zs);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = stateColor || isSelected ? T.halo : T.standText;
        ctx.fillText(s.label, lx, boxY + 0.5 / zs);
      } else if (smallLabels) {
        const box = { x: lx - s.label.length * 1.15 - 0.5, y: ly - 2.0, w: s.label.length * 2.3 + 1.0, h: 4.0 };
        if (!taken.some(r => rectsOverlap(r, box))) {
          taken.push(box);
          ctx.font = '700 3.6px "Montserrat Alternates", sans-serif';
          haloText(ctx, s.label, lx, ly, T.standNum, T.halo, 1.4);
        }
      }
    }
    ctx.restore();
  }
}

/** Закрытая стоянка: красный крест поверх разметки */
export function drawClosedStands(f: Frame, ids: ReadonlySet<string>) {
  if (ids.size === 0) return;
  const { ctx, scene, ks } = f;
  const r = ks(9, 11);
  ctx.save();
  ctx.lineCap = 'round';
  for (const s of scene.stands) {
    if (!ids.has(s.id)) continue;
    ctx.beginPath();
    ctx.arc(s.x, s.y, r * 1.35, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(220,38,38,.22)';
    ctx.fill();
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = ks(2.2, 2.6);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(s.x - r * .7, s.y - r * .7); ctx.lineTo(s.x + r * .7, s.y + r * .7);
    ctx.moveTo(s.x + r * .7, s.y - r * .7); ctx.lineTo(s.x - r * .7, s.y + r * .7);
    ctx.stroke();
  }
  ctx.restore();
}

/** Подсветка того, что собираются закрыть (точки в процентах карты) */
export function drawClosurePreview(f: Frame, points: { x: number; y: number }[]) {
  const { ctx, ks, pctToLogical, dashOffset } = f;
  if (points.length === 0) return;
  ctx.save();
  ctx.strokeStyle = '#fb923c';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (points.length === 1) {
    const c = pctToLogical(points[0].x, points[0].y);
    ctx.lineWidth = ks(3, 3);
    ctx.beginPath();
    ctx.arc(c.x, c.y, ks(16, 18), 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.lineWidth = ks(5, 6);
    ctx.setLineDash([ks(10, 12), ks(7, 8)]);
    ctx.lineDashOffset = dashOffset;
    ctx.beginPath();
    points.forEach((p, i) => { const q = pctToLogical(p.x, p.y); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
    ctx.stroke();
  }
  ctx.restore();
}

/** Плашки стоянок схемы (свой полигон): номер, тип борта, цвет вызова или готовности, прогресс работ */
export function drawSchematicStands(f: Frame, o: { tasks: OtoTask[]; selectedStandId: string | null; hoveredNodeId: string | null; coverages: StandCoverageResult[] | null; realNow: number }) {
  const { ctx, T, C, scene, zs, now, dashOffset } = f;
  const { tasks, selectedStandId, hoveredNodeId, realNow } = o;
  for (const s of scene.stands) {
    const r = rectOf(s);
    const isSelected = selectedStandId === s.id;
    const isHovered = hoveredNodeId === s.id;
    // Несколько вызовов на стоянке: цвет по самому срочному
    const task = tasks
      .filter(t => (t.status === 'DISPATCHED' || t.status === 'WORKING') && t.standId === s.id)
      .sort((a, c) => (a.priority === 'AOG' ? 0 : 1) - (c.priority === 'AOG' ? 0 : 1))[0];
    const recentDone = !task && tasks.some(t => t.status === 'COMPLETED' && t.standId === s.id && (t as any).completedAtMs && realNow - (t as any).completedAtMs < 5000);
    const stateColor = task
      ? (task.priority === 'AOG' ? C.aog : task.status === 'WORKING' ? C.working : C.transit)
      : recentDone ? C.free : null;
    let coverColor: string | null = null;
    if (!stateColor && o.coverages) {
      const cov = o.coverages.find(c => c.stand.id === s.id);
      if (cov) coverColor = cov.status === 'ok' ? COVERAGE_COLORS.ok : cov.status === 'warning' ? COVERAGE_COLORS.warning : COVERAGE_COLORS.danger;
    }
    const tint = stateColor ?? coverColor;

    ctx.save();
    // Яркая аэродромная разметка стоянки в стиле СВО (ореол, круг стоянки и Т-линия)
    const standRadius = Math.max(14, 18 * s.k);
    const glowRadius = Math.max(22, 28 * s.k);
    const glow = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, glowRadius);
    const glowColor = tint || (isSelected ? '#8B9CFF' : '#38bdf8');
    glow.addColorStop(0, `${glowColor}44`);
    glow.addColorStop(0.65, `${glowColor}18`);
    glow.addColorStop(1, `${glowColor}00`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(s.x, s.y, glowRadius, 0, Math.PI * 2);
    ctx.fill();

    // Круговой контур стоянки
    ctx.strokeStyle = tint || (isSelected ? '#8B9CFF' : 'rgba(56, 189, 248, 0.65)');
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(s.x, s.y, standRadius, 0, Math.PI * 2);
    ctx.stroke();

    // Жёлтая осевая Т-отметка стоянки ВС
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(s.x, s.y - standRadius * 0.65);
    ctx.lineTo(s.x, s.y + standRadius * 0.65);
    ctx.moveTo(s.x - 5 * s.k, s.y + standRadius * 0.35);
    ctx.lineTo(s.x + 5 * s.k, s.y + standRadius * 0.35);
    ctx.stroke();

    // Пульсирующая рамка: у стоянки идёт работа или она выбрана
    if (task || isSelected) {
      const pulse = 3 + Math.sin(now / 180) * 1.6;
      ctx.strokeStyle = isSelected ? T.selected : stateColor!;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([2, 4]);
      ctx.lineDashOffset = dashOffset;
      ctx.beginPath();
      ctx.roundRect(r.x - pulse, r.y - pulse, r.w + pulse * 2, r.h + pulse * 2, 8);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, 5 * s.k);
    ctx.fill();
    if (tint) {
      ctx.fillStyle = `${tint}3d`;
      ctx.fill();
    }
    ctx.strokeStyle = isSelected ? '#8B9CFF' : tint ?? (isHovered ? '#60a5fa' : '#38bdf8');
    ctx.lineWidth = (isSelected ? 2.6 : tint || isHovered ? 2 : 1.6) * Math.max(0.6, s.k);
    if (isSelected) {
      ctx.shadowColor = '#8B9CFF';
      ctx.shadowBlur = 10;
    }
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Номер стоянки — крупно; если не помещается, шрифт уменьшается
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Плотные стоянки (k < 1): шрифт и подпись сжимаются вместе с плашкой, тип борта скрывается
    const compact = s.k < 0.55;
    let fs = 14 * s.k;
    const minFs = 9 * s.k;
    ctx.font = `700 ${fs}px "Montserrat Alternates", sans-serif`;
    while (fs > minFs && ctx.measureText(s.label).width > r.w - 6 * s.k) {
      fs -= 1 * s.k;
      ctx.font = `700 ${fs}px "Montserrat Alternates", sans-serif`;
    }
    ctx.fillStyle = stateColor ?? (isSelected ? '#ffffff' : '#f8fafc');
    // Номер мельче 4.5 пикселей не прочесть: на общем виде остаются одни плашки, цифры появляются при приближении
    const readable = fs * zs >= 4.5;
    if (readable) ctx.fillText(s.label, s.x, compact ? s.y : s.y - 5 * s.k);
    if (!compact && readable) {
      ctx.font = `600 ${8.5 * s.k}px "Montserrat Alternates", sans-serif`;
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(shortAircraft(s.aircraftType), s.x, s.y + 9 * s.k);
    }

    // Прогресс работ у борта
    if (task && task.status === 'WORKING') {
      const ratio = Math.min(1, Math.max(0, (task.elapsedWorkSec || 0) / (task.targetWorkSec || 40)));
      const barY = r.y + r.h + 3;
      ctx.fillStyle = T.standBg;
      ctx.beginPath();
      ctx.roundRect(r.x, barY, r.w, 4, 2);
      ctx.fill();
      ctx.fillStyle = stateColor!;
      ctx.beginPath();
      ctx.roundRect(r.x, barY, Math.max(2, r.w * ratio), 4, 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
