/**
 * Неподвижный фон: сетка, перроны, рулёжки, ВПП, здания, дороги, подписи терминалов и разметка
 * стоянок. Рисуется в отдельный холст только при сдвиге, масштабе, теме или смене схемы,
 * а каждый кадр копируется одним drawImage: на полном Шереметьево это тысячи сегментов.
 */
import { FIELD_H, FIELD_W, MapScene, Rect, SVO_UNITS_PER_M } from '../../services/mapScene';
import { drawStandMarking, haloText, roundedPolygonPath } from '../primitives';
import { hairline, screenDash } from '../geometry';
import { STATIC_PAD } from '../frame';
import type { MapTheme } from '../theme';

export interface StaticPaths {
  /** closedVehicle / closedWalk — участок открыт для одних и закрыт для других: поверх дороги */
  roads: { open: Path2D; tunnel: Path2D; closed: Path2D; closedVehicle: Path2D; closedWalk: Path2D };
  ground: { apron: Path2D; taxi: Path2D; context: Path2D; spur: Path2D };
}

/** Рисует фон в ctx со сдвигом pan; возвращает прямоугольники подписей терминалов (для раскладки других подписей) */
export function drawStaticLayer(
  ctx: CanvasRenderingContext2D,
  pan: { x: number; y: number },
  o: {
    dpr: number; width: number; height: number; T: MapTheme; scene: MapScene; zs: number; ks: (base: number, screen: number) => number; paths: StaticPaths; isCustomMode: boolean;
    /** Подложка: готовая картинка и где её рисовать (центр, размер, поворот в логических координатах) */
    underlay?: { img: CanvasImageSource; cx: number; cy: number; w: number; h: number; rad: number; opacity: number } | null;
  }
): Rect[] {
  const { dpr, width, height, T, scene, zs, ks, isCustomMode } = o;
  const roadPaths = o.paths.roads;
  const groundPaths = o.paths.ground;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = T.bg;
  ctx.fillRect(0, 0, width + 2 * STATIC_PAD, height + 2 * STATIC_PAD);
  ctx.translate(pan.x + STATIC_PAD, pan.y + STATIC_PAD);
  ctx.scale(zs, zs);
  // --- Подложка: самый нижний слой, под сеткой, дорогами и стоянками ---
  const u = o.underlay;
  if (u) {
    ctx.save();
    ctx.globalAlpha = u.opacity;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(u.cx, u.cy);
    if (u.rad) ctx.rotate(u.rad);
    ctx.drawImage(u.img, -u.w / 2, -u.h / 2, u.w, u.h);
    ctx.restore();
  }
  // --- Сетка поля: 200 × 140 м, едва заметная ---
  ctx.save();
  ctx.strokeStyle = T.grid;
  ctx.lineWidth = 1 / zs;
  ctx.beginPath();
  for (let x = 0; x <= FIELD_W; x += 50) { ctx.moveTo(x, 0); ctx.lineTo(x, FIELD_H); }
  for (let y = 0; y <= FIELD_H; y += 50) { ctx.moveTo(0, y); ctx.lineTo(FIELD_W, y); }
  ctx.stroke();
  ctx.restore();

  // --- Перроны, рулёжки, здания у перрона (настоящий аэродром) ---
  if (scene.marked) {
    ctx.save();
    // При активной подложке перрон не закрашивается глухим цветом, чтобы не закрывать спутниковый снимок
    if (!u) {
      ctx.fillStyle = T.apron;
      ctx.fill(groundPaths.apron);
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // рулёжка: тёмное полотно только без подложки, а осевая штриховая видна всегда
    if (!u) {
      ctx.strokeStyle = T.taxiway;
      ctx.lineWidth = 16 * SVO_UNITS_PER_M;
      ctx.stroke(groundPaths.taxi);
    }
    ctx.strokeStyle = u ? 'rgba(150, 196, 240, 0.45)' : T.taxiwayLine;
    ctx.lineWidth = Math.min(1.2, 1.4 / zs);
    ctx.lineCap = 'butt';
    ctx.setLineDash(screenDash([5, 4], zs));
    ctx.stroke(groundPaths.taxi);
    ctx.setLineDash([]);
    if (!u) {
      ctx.fillStyle = T.context;
      ctx.fill(groundPaths.context);
    }
    ctx.strokeStyle = T.contextStroke;
    ctx.lineWidth = 0.5;
    ctx.stroke(groundPaths.context);
    ctx.restore();
  }

  // --- ВПП ---
  for (const rw of scene.runways) {
    const dx = rw.b.x - rw.a.x;
    const dy = rw.b.y - rw.a.y;
    const len = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const W = rw.width;
    ctx.save();
    ctx.translate(rw.a.x, rw.a.y);
    ctx.rotate(ang);
    ctx.fillStyle = T.runwayFill;
    ctx.strokeStyle = T.runwayEdge;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(0, -W / 2, len, W, 2);
    ctx.fill();
    ctx.stroke();
    // Осевая и «зебра» торцов
    ctx.strokeStyle = T.runwayMark;
    ctx.lineWidth = 1;
    ctx.setLineDash([12, 9]);
    ctx.beginPath();
    ctx.moveTo(34, 0);
    ctx.lineTo(len - 34, 0);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = T.runwayMark;
    const stripes = Math.max(2, Math.floor(W / 3.2));
    for (let i = 0; i < stripes; i++) {
      const sy = -W / 2 + 1.5 + i * ((W - 3) / stripes);
      ctx.fillRect(4, sy, 9, (W - 3) / stripes - 1);
      ctx.fillRect(len - 13, sy, 9, (W - 3) / stripes - 1);
    }
    // Обозначения торцов: «06L» у начала, «24R» у конца
    const ends = rw.name.match(/(\d{2}[LRC]?)\s*\/\s*(\d{2}[LRC]?)/);
    ctx.font = '700 9px "Montserrat Alternates", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = T.runwayText;
    if (ends) {
      ctx.textAlign = 'left';
      ctx.fillText(ends[1], 16, 0);
      ctx.textAlign = 'right';
      ctx.fillText(ends[2], len - 16, 0);
    } else {
      ctx.textAlign = 'center';
      ctx.fillText(rw.name, len / 2, W / 2 + 9);
    }
    ctx.restore();
  }

  // --- Терминалы ---
  ctx.save();
  ctx.fillStyle = T.terminalFill;
  ctx.strokeStyle = T.terminalStroke;
  ctx.lineWidth = Math.min(scene.marked ? 0.8 : 1.2, 1.2 / zs);
  for (const t of scene.terminals) {
    ctx.beginPath();
    if (t.arc) {
      ctx.arc(t.arc.cx, t.arc.cy, t.arc.r, t.arc.start, t.arc.end);
      ctx.closePath();
    } else if (t.points) {
      roundedPolygonPath(ctx, t.points, Math.min(2, 3 / zs));
    }
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  // --- Дороги: обводка, полотно, осевая ---
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // На настоящем аэродроме служебная дорога в масштабе: четкие линии без раздутия в толстые трубы
  const roadCasingW = scene.marked ? Math.min(3.2, 3.8 / zs) : Math.min(5.5, 6.5 / zs);
  const roadFillW = scene.marked ? Math.min(1.8, 2.2 / zs) : Math.min(3.2, 3.8 / zs);
  ctx.strokeStyle = T.roadCasing;
  ctx.lineWidth = roadCasingW;
  ctx.stroke(roadPaths.open);
  ctx.stroke(roadPaths.tunnel);
  ctx.strokeStyle = T.roadFill;
  ctx.lineWidth = roadFillW;
  ctx.stroke(roadPaths.open);
  if (scene.marked) {
    // съезды с дороги к борту и пешеходные связи: тёмно-серый штрих
    ctx.strokeStyle = T.spur;
    ctx.lineWidth = Math.min(1.1, 1.3 / zs);
    ctx.lineCap = 'butt';
    ctx.setLineDash(screenDash([4, 4], zs));
    ctx.stroke(groundPaths.spur);
    ctx.setLineDash([]);
  } else {
    ctx.strokeStyle = T.roadCenter;
    ctx.lineWidth = 0.8;
    ctx.setLineDash([5, 9]);
    ctx.stroke(roadPaths.open);
  }
  // Тоннель: подземный участок — пунктир по тёмному коридору
  ctx.strokeStyle = T.tunnel;
  ctx.lineWidth = 3;
  // Торцы пунктира прямые: круглые наконечники при экранном шаге съедают промежутки
  ctx.lineCap = 'butt';
  ctx.setLineDash(screenDash([22, 12], zs));
  ctx.stroke(roadPaths.tunnel);
  // Перекрытые дороги — оранжевый пунктир: оранжевый на карте значит только «перекрыто»
  ctx.strokeStyle = T.closed;
  ctx.lineWidth = 3.2;
  ctx.setLineDash(screenDash([4, 6], zs));
  ctx.stroke(roadPaths.closed);
  // Закрыто только для транспорта — длинный штрих поверх дороги, только для пеших — точки
  ctx.lineWidth = 2.4;
  ctx.setLineDash(screenDash([12, 6], zs));
  ctx.stroke(roadPaths.closedVehicle);
  ctx.lineCap = 'round';
  ctx.setLineDash(screenDash([0.5, 6], zs));
  ctx.stroke(roadPaths.closedWalk);
  ctx.lineCap = 'butt';
  ctx.setLineDash([]);
  ctx.restore();

  // Подпись тоннеля вдоль оси
  for (const r of scene.roads) {
    if (!r.tunnel) continue;
    const len = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
    if (len < 60) continue;
    let ang = Math.atan2(r.b.y - r.a.y, r.b.x - r.a.x);
    if (ang > Math.PI / 2) ang -= Math.PI;
    if (ang < -Math.PI / 2) ang += Math.PI;
    ctx.save();
    ctx.translate((r.a.x + r.b.x) / 2, (r.a.y + r.b.y) / 2);
    ctx.rotate(ang);
    const tf = ks(9, 11);
    ctx.font = `600 ${tf}px "Montserrat Alternates", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    haloText(ctx, isCustomMode ? 'тоннель' : 'тоннель МТК', 0, -tf * 1.1, T.terminalText, T.halo, (3 * tf) / 9);
    ctx.restore();
  }

  // --- Подписи терминалов ---
  ctx.save();
  const tfs = ks(12, 14);
  ctx.font = `600 ${tfs}px "Montserrat Alternates", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const terminalLabelRects: Rect[] = [];
  for (const t of scene.terminals) {
    if (!t.labelAt || !t.name) continue;
    haloText(ctx, t.name, t.labelAt.x, t.labelAt.y, T.terminalText, T.halo, (3.5 * tfs) / 12);
    const tw = ctx.measureText(t.name).width;
    terminalLabelRects.push({ x: t.labelAt.x - tw / 2, y: t.labelAt.y - tfs * 0.6, w: tw, h: tfs * 1.2 });
  }
  ctx.restore();

  // разметка всех стоянок: линия заруливания, стоп-линия, бледный силуэт места
  if (scene.marked) for (const st of scene.stands) drawStandMarking(ctx, st, zs, { lead: T.standLead, ghostFill: T.ghostFill, ghostStroke: T.ghostStroke });
  ctx.restore();
  return terminalLabelRects;
}
