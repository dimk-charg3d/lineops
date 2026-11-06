/**
 * ============================================================================
 * КАРТИНКА МАРШРУТА ДЛЯ МЕССЕНДЖЕРА (ROUTE IMAGE)
 * ----------------------------------------------------------------------------
 * Схема пути сотрудника к борту одним SVG: та же сцена перрона, что на карте
 * диспетчерской (mapScene), обрезанная вокруг маршрута, с заголовком — стоянка,
 * неисправность, время в пути, длина, транспорт, срок по регламенту.
 *
 * Строится один раз на вызов: сервер переводит SVG в PNG и отправляет в бот
 * фотографией (дальше Telegram отдаёт её по file_id без повторной отрисовки).
 * Модуль не зависит от DOM — работает и в браузере, и на сервере.
 * ============================================================================
 */
import { FIELD_H, FIELD_W, MapScene, Pt, rectOf, shortAircraft, SVO_UNITS_PER_M } from './mapScene';
import { aircraftSpec } from './aircraftSprite';
import { BRAND, markInner } from '../brand/mark';

export interface RouteImageInput {
  scene: MapScene;
  /** Путевые точки в процентах карты (0..100), от сотрудника к борту */
  waypoints: { x: number; y: number }[];
  /** Стоянка назначения — подсвечивается */
  standId?: string;
  title: string;
  subtitle?: string;
  /** Плашки под заголовком: «7 мин», «540 м», «пешком» */
  chips?: string[];
  /** Строка внизу: «Прибыть до 10:42 по регламенту» */
  footer?: string;
  aog?: boolean;
  /** Красная плашка справа вместо «AOG»: «ЧС» */
  badge?: string;
}

const W = 1280;
const H = 860;
const HEAD = 150;
const FOOT = 64;

const C = {
  bg: '#0a0e13',
  grid: 'rgba(148,163,184,0.07)',
  terminal: '#18212d',
  terminalStroke: '#2e3b4d',
  terminalText: '#93a3b8',
  runway: '#141b24',
  roadCasing: '#18212c',
  road: '#3b4b5f',
  stand: '#121a24',
  standStroke: '#3a4a5e',
  text: '#e2e8f0',
  text2: '#94a3b8',
  text3: '#64748b',
  accent: '#3b82f6',
  route: '#38bdf8',
  start: '#22c55e',
  aog: '#ef4444',
  chip: '#172131',
  apron: '#111821',
  taxiway: '#18212c',
  taxiwayLine: 'rgba(234,179,8,0.35)',
  context: '#0f151c',
  lead: 'rgba(234,196,110,0.55)',
  ghost: 'rgba(148,163,184,0.45)'
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f = (n: number) => Math.round(n * 10) / 10;

/** Окно сцены вокруг маршрута с полями, в пропорциях области карты на картинке */
function viewWindow(points: Pt[], areaW: number, areaH: number) {
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  let x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
  const pad = 70;
  x1 -= pad; x2 += pad; y1 -= pad; y2 += pad;
  // Не мельче 380 × 260: короткий маршрут показывается с окрестностями
  const minW = 380, minH = 260;
  if (x2 - x1 < minW) { const c = (x1 + x2) / 2; x1 = c - minW / 2; x2 = c + minW / 2; }
  if (y2 - y1 < minH) { const c = (y1 + y2) / 2; y1 = c - minH / 2; y2 = c + minH / 2; }
  const aspect = areaW / areaH;
  let w = x2 - x1, h = y2 - y1;
  if (w / h > aspect) { const nh = w / aspect; y1 -= (nh - h) / 2; h = nh; }
  else { const nw = h * aspect; x1 -= (nw - w) / 2; w = nw; }
  return { x: x1, y: y1, w, h };
}

export function renderRouteSvg(input: RouteImageInput): string {
  const { scene } = input;
  const pts = input.waypoints.map(p => ({ x: (p.x / 100) * FIELD_W, y: (p.y / 100) * FIELD_H }));
  const stand = scene.stands.find(s => s.id === input.standId);
  const focus = [...pts];
  if (stand) focus.push({ x: stand.x, y: stand.y });
  if (focus.length === 0) focus.push({ x: FIELD_W / 2, y: FIELD_H / 2 });

  const areaW = W, areaH = H - HEAD - FOOT;
  const v = viewWindow(focus, areaW, areaH);
  const k = areaW / v.w;
  // Логические координаты сцены → пиксели картинки
  const X = (x: number) => f((x - v.x) * k);
  const Y = (y: number) => f(HEAD + (y - v.y) * k);
  const s = (n: number) => f(n * k);

  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Golos Text, sans-serif">`);
  out.push(`<rect width="${W}" height="${H}" fill="${C.bg}"/>`);
  out.push(`<defs><clipPath id="map"><rect x="0" y="${HEAD}" width="${areaW}" height="${areaH}"/></clipPath></defs>`);

  // Сетка-«чертёж»
  out.push(`<g stroke="${C.grid}" stroke-width="1">`);
  for (let x = 0; x <= W; x += 40) out.push(`<line x1="${x}" y1="${HEAD}" x2="${x}" y2="${H - FOOT}"/>`);
  for (let y = HEAD; y <= H - FOOT; y += 40) out.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}"/>`);
  out.push('</g>');

  out.push('<g clip-path="url(#map)">');
  const poly = (pts: Pt[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x)} ${Y(p.y)}`).join('');
  // Настоящий аэродром: перроны, рулёжки с осевой, здания у перрона
  if (scene.marked) {
    out.push(`<path d="${scene.aprons.map(a => poly(a) + 'Z').join('')}" fill="${C.apron}"/>`);
    const tw = scene.taxiways.map(poly).join('');
    out.push(`<path d="${tw}" stroke="${C.taxiway}" stroke-width="${s(23 * SVO_UNITS_PER_M)}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`);
    out.push(`<path d="${tw}" stroke="${C.taxiwayLine}" stroke-width="1" fill="none"/>`);
    out.push(`<path d="${scene.context.map(b => poly(b) + 'Z').join('')}" fill="${C.context}"/>`);
  }
  // ВПП
  for (const r of scene.runways) {
    out.push(`<line x1="${X(r.a.x)}" y1="${Y(r.a.y)}" x2="${X(r.b.x)}" y2="${Y(r.b.y)}" stroke="${C.runway}" stroke-width="${s(r.width)}" stroke-linecap="butt"/>`);
  }
  // Терминалы
  for (const t of scene.terminals) {
    if (t.points) {
      out.push(`<polygon points="${t.points.map(p => `${X(p.x)},${Y(p.y)}`).join(' ')}" fill="${C.terminal}" stroke="${C.terminalStroke}" stroke-width="1.5"/>`);
    } else if (t.arc) {
      const { cx, cy, r, start, end } = t.arc;
      const a = { x: cx + r * Math.cos(start), y: cy + r * Math.sin(start) };
      const b = { x: cx + r * Math.cos(end), y: cy + r * Math.sin(end) };
      const large = Math.abs(end - start) > Math.PI ? 1 : 0;
      out.push(`<path d="M${X(a.x)} ${Y(a.y)} A${s(r)} ${s(r)} 0 ${large} 1 ${X(b.x)} ${Y(b.y)} Z" fill="${C.terminal}" stroke="${C.terminalStroke}" stroke-width="1.5"/>`);
    }
  }
  // Дороги: обводка и полотно
  // (съезды к бортам на настоящем аэродроме — тонким пунктиром, по ним маршрут подходит к самолёту)
  const roads = scene.roads.filter(r => !r.spur).map(r => `M${X(r.a.x)} ${Y(r.a.y)}L${X(r.b.x)} ${Y(r.b.y)}`).join('');
  out.push(`<path d="${roads}" stroke="${C.roadCasing}" stroke-width="${s(scene.marked ? 3.6 : 8)}" stroke-linecap="round" fill="none"/>`);
  out.push(`<path d="${roads}" stroke="${C.road}" stroke-width="${s(scene.marked ? 2.2 : 4.6)}" stroke-linecap="round" fill="none"/>`);
  const spurs = scene.roads.filter(r => r.spur).map(r => `M${X(r.a.x)} ${Y(r.a.y)}L${X(r.b.x)} ${Y(r.b.y)}`).join('');
  if (spurs) out.push(`<path d="${spurs}" stroke="${C.road}" stroke-width="1.2" stroke-dasharray="3 3" fill="none"/>`);
  // Подписи терминалов
  for (const t of scene.terminals) {
    if (!t.labelAt || !t.name) continue;
    out.push(`<text x="${X(t.labelAt.x)}" y="${Y(t.labelAt.y)}" fill="${C.terminalText}" font-size="${f(Math.max(12, s(12)))}" font-weight="600" text-anchor="middle" dominant-baseline="middle">${esc(t.name)}</text>`);
  }
  // Маршрут — под плашками: стоянка назначения подсвечена рамкой
  if (pts.length > 1) {
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.x)} ${Y(p.y)}`).join('');
    const col = input.aog ? C.aog : C.route;
    out.push(`<path d="${d}" stroke="${col}" stroke-opacity="0.25" stroke-width="16" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`);
    out.push(`<path d="${d}" stroke="${col}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`);
    out.push(`<path d="${d}" stroke="#fff" stroke-opacity="0.85" stroke-width="2" stroke-dasharray="6 14" stroke-linecap="round" fill="none"/>`);
  }
  // Базы
  for (const fac of scene.facilities) {
    const r = scene.marked ? rectOf({ ...fac, w: fac.w * 0.5, h: fac.h * 0.5 }) : rectOf(fac);
    out.push(`<rect x="${X(r.x)}" y="${Y(r.y)}" width="${s(r.w)}" height="${s(r.h)}" rx="${s(5)}" fill="${C.stand}" stroke="${fac.kind === 'PARKING' ? C.text3 : C.accent}" stroke-width="1.5"${fac.kind === 'PARKING' ? ' stroke-dasharray="5 4"' : ''}/>`);
    out.push(`<text x="${X(fac.x)}" y="${Y(fac.y)}" fill="${C.text2}" font-size="${f(Math.max(11, s(10)))}" font-weight="700" text-anchor="middle" dominant-baseline="middle">${esc(fac.code)}</text>`);
  }
  // Стоянки
  for (const st of scene.stands) {
    if (scene.marked && st.heading !== undefined) {
      // разметка: линия заруливания, силуэт борта в масштабе (фюзеляж, крыло, стабилизатор), номер за хвостом
      const target = st.id === input.standId;
      const col = target ? (input.aog ? C.aog : C.route) : C.ghost;
      const sp = aircraftSpec(st.aircraftType, SVO_UNITS_PER_M);
      const cx = Math.cos(st.heading), sy = Math.sin(st.heading);
      const at = (along: number, side: number) => `${X(st.x + cx * along - sy * side)} ${Y(st.y + sy * along + cx * side)}`;
      if (st.lead) out.push(`<path d="${poly(st.lead)}" stroke="${C.lead}" stroke-width="1.2" fill="none"/>`);
      const L = sp.length / 2, S = sp.span / 2, wing = L * 0.15, tail = -L * 0.85;
      out.push(`<path d="M${at(L, 0)}L${at(-L, 0)}M${at(wing, -S)}L${at(wing - L * 0.25, 0)}L${at(wing, S)}M${at(tail, -S * 0.35)}L${at(-L, 0)}L${at(tail, S * 0.35)}" stroke="${col}" stroke-width="${target ? 3 : 1.6}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`);
      const back = L + 4;
      const lx = X(st.x - cx * back), ly = Y(st.y - sy * back);
      if (target) {
        out.push(`<circle cx="${X(st.x)}" cy="${Y(st.y)}" r="${f(s(sp.span * 0.7))}" fill="none" stroke="${col}" stroke-width="3"/>`);
        out.push(`<rect x="${f(lx - 26)}" y="${f(ly - 15)}" width="52" height="30" rx="8" fill="${col}"/>`);
        out.push(`<text x="${lx}" y="${ly + 1}" fill="#06121f" font-size="18" font-weight="800" text-anchor="middle" dominant-baseline="middle">${esc(st.label)}</text>`);
      } else if (s(4.2) >= 10) {
        // мелкий масштаб (маршрут через весь аэродром): номера соседей слиплись бы, остаётся только цель
        out.push(`<text x="${lx}" y="${ly}" fill="${C.text2}" font-size="${f(s(4.2))}" font-weight="700" text-anchor="middle" dominant-baseline="middle">${esc(st.label)}</text>`);
      }
      continue;
    }
    const r = rectOf(st);
    const target = st.id === input.standId;
    const stroke = target ? (input.aog ? C.aog : C.route) : C.standStroke;
    out.push(`<rect x="${X(r.x)}" y="${Y(r.y)}" width="${s(r.w)}" height="${s(r.h)}" rx="${s(4)}" fill="${C.stand}" stroke="${stroke}" stroke-width="${target ? 3 : 1.2}"/>`);
    out.push(`<text x="${X(st.x)}" y="${Y(st.y - 4)}" fill="${target ? C.text : C.text2}" font-size="${f(Math.max(12, s(13)))}" font-weight="700" text-anchor="middle" dominant-baseline="middle">${esc(st.label)}</text>`);
    out.push(`<text x="${X(st.x)}" y="${Y(st.y + 9)}" fill="${C.text3}" font-size="${f(Math.max(9, s(8)))}" text-anchor="middle" dominant-baseline="middle">${esc(shortAircraft(st.aircraftType))}</text>`);
  }
  // Откуда выходит сотрудник — поверх плашек, чтобы было видно
  if (pts.length > 1) {
    const a = pts[0];
    out.push(`<circle cx="${X(a.x)}" cy="${Y(a.y)}" r="12" fill="${C.start}" stroke="${C.bg}" stroke-width="4"/>`);
    out.push(`<rect x="${X(a.x) - 52}" y="${Y(a.y) - 46}" width="104" height="28" rx="14" fill="${C.start}"/>`);
    out.push(`<text x="${X(a.x)}" y="${Y(a.y) - 32}" fill="#06210f" font-size="15" font-weight="700" text-anchor="middle" dominant-baseline="middle">Вы здесь</text>`);
  }
  out.push('</g>');

  // Заголовок
  out.push(`<rect width="${W}" height="${HEAD}" fill="#0d131b"/><line x1="0" y1="${HEAD}" x2="${W}" y2="${HEAD}" stroke="#1e293b" stroke-width="2"/>`);
  out.push(`<rect x="40" y="34" width="8" height="82" rx="4" fill="${input.aog ? C.aog : C.accent}"/>`);
  out.push(`<text x="68" y="74" fill="${C.text}" font-size="44" font-weight="800">${esc(input.title)}</text>`);
  if (input.subtitle) out.push(`<text x="68" y="112" fill="${C.text2}" font-size="24">${esc(input.subtitle)}</text>`);
  let cx = W - 40;
  for (const chip of [...(input.chips ?? [])].reverse()) {
    const w = Math.round(chip.length * 13 + 40);
    cx -= w;
    out.push(`<rect x="${cx}" y="46" width="${w}" height="52" rx="12" fill="${C.chip}" stroke="#263244"/>`);
    out.push(`<text x="${cx + w / 2}" y="73" fill="${C.text}" font-size="24" font-weight="700" text-anchor="middle" dominant-baseline="middle">${esc(chip)}</text>`);
    cx -= 12;
  }
  if (input.aog) {
    out.push(`<rect x="${W - 150}" y="108" width="110" height="30" rx="8" fill="${C.aog}"/><text x="${W - 95}" y="124" fill="#fff" font-size="17" font-weight="800" text-anchor="middle" dominant-baseline="middle">${esc(input.badge ?? 'AOG')}</text>`);
  }

  // Подвал
  out.push(`<rect y="${H - FOOT}" width="${W}" height="${FOOT}" fill="#0d131b"/><line x1="0" y1="${H - FOOT}" x2="${W}" y2="${H - FOOT}" stroke="#1e293b" stroke-width="2"/>`);
  if (input.footer) out.push(`<text x="40" y="${H - FOOT / 2}" fill="${C.text}" font-size="22" font-weight="600" dominant-baseline="middle">${esc(input.footer)}</text>`);
  // Фирменный знак справа внизу и подпись левее него
  const bk = 0.82, mx = W - 40 - 41 * bk - 4, my = H - FOOT / 2 - 30 * bk - 2;
  out.push(`<g transform="translate(${f(mx - 7 * bk)} ${f(my - 4 * bk + 2)}) scale(${bk})">${markInner('rt-mark', BRAND.blue, '#ffffff')}</g>`);
  out.push(`<text x="${f(mx - 14)}" y="${H - FOOT / 2}" fill="${C.text3}" font-size="18" font-weight="700" text-anchor="end" dominant-baseline="middle">LineOps · маршрут по дорогам перрона</text>`);
  out.push('</svg>');
  return out.join('');
}
