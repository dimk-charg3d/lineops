/** Самолёты: у стоянок с вызовами и поток рейсов. 'ground' — на земле (под плашками), 'air' — в воздухе (поверх) */
import { aircraftSpec, drawAircraft } from '../../services/aircraftSprite';
import { arrivalFrame, departureFrame, FlightFrame } from '../../services/aircraftFlight';
import type { AirTraffic } from '../../services/airTraffic';
import { SceneStand, SVO_UNITS_PER_M } from '../../services/mapScene';
import type { Aircraft } from '../aircraftLifecycle';
import type { Frame } from '../frame';

export function drawAircraftLayer(f0: Frame, layer: 'ground' | 'air', aircraft: Map<string, Aircraft>, standById: Map<string, SceneStand>) {
  const { ctx, C, theme, scene, zs, now, inView } = f0;
  for (const [standId, ac] of aircraft) {
    const st = standById.get(standId);
    if (!st) continue;
    const real = scene.marked && st.heading !== undefined;
    const spec = aircraftSpec(st.aircraftType, real ? SVO_UNITS_PER_M : Math.max(0.25, 0.78 * scene.k));
    // у борта в масштабе тень, дым и огни соразмерно меньше
    const u = real ? 0.3 : 1;
    const col = ac.aog ? C.aog : C.transit;
    const elapsed = now - ac.start;
    const f: FlightFrame = ac.phase === 'ARRIVING' ? arrivalFrame(ac.plan, elapsed)
      : ac.phase === 'DEPARTING' ? departureFrame(ac.plan, elapsed)
      : { x: ac.park.x, y: ac.park.y, heading: ac.heading, scale: 1, alpha: 1, done: false, stage: 'TAXI' };
    const airborne = f.scale > 1.04;
    if ((layer === 'air') !== airborne) continue;
    if (!inView(f.x, f.y, spec.span * f.scale + 20)) continue;
    // мелкий на экране борт — простым силуэтом: детали и огни всё равно не различить
    const tiny = spec.length * f.scale * zs < 22;
    ctx.save();
    // дым от шин в момент касания
    if (ac.phase === 'ARRIVING' && (f.stage === 'ROLL' || (f.stage === 'AIR' && f.scale < 1.15))) {
      const k = f.stage === 'ROLL' ? Math.min(1, (elapsed - 1900) / 900) : 0;
      for (let i = 0; i < 5; i++) {
        const kk = k - i * 0.14;
        if (kk <= 0 || kk >= 1) continue;
        ctx.globalAlpha = 0.4 * (1 - kk);
        ctx.fillStyle = theme === 'dark' ? '#cbd5e1' : '#64748b';
        ctx.beginPath();
        ctx.arc(f.x - Math.cos(f.heading) * (4 + i * 7 + kk * 12) * u, f.y - Math.sin(f.heading) * (4 + i * 7 + kk * 12) * u, (1.8 + kk * 5) * u, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const lift = f.scale - 1;
    ctx.globalAlpha = 1;
    if (lift > 0.02) drawAircraft(ctx, spec, f.x + (5 + lift * 14) * u, f.y + (7 + lift * 18) * u, f.heading, 1 + lift * 0.25, { fill: '#000000', stroke: '#000000', alpha: 0.28 * f.alpha / (1 + lift), lineScale: u, plain: true });
    // подсветка движущегося борта: у борта в масштабе — одно цветное пятно вместо размытия
    // каждой детали (размытие тени — самая дорогая операция холста)
    const moving = ac.phase !== 'PARKED';
    if (moving && real) {
      ctx.globalAlpha = 0.28 * f.alpha;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(f.x, f.y, spec.span * f.scale * 0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    drawAircraft(ctx, spec, f.x, f.y, f.heading, f.scale, {
      fill: theme === 'dark' ? '#eef2f8' : '#ffffff',
      stroke: theme === 'dark' ? '#6b7c92' : '#334155',
      livery: '#1e3a8a',
      glow: moving && !real ? col : undefined,
      alpha: f.alpha,
      lightsT: tiny ? undefined : now + standId.length * 137,
      lineScale: u,
      plain: tiny
    });
    // кольцо на стоянке сразу после остановки
    if (ac.phase === 'PARKED' && ac.arrived && elapsed < 900) {
      const k = elapsed / 900;
      ctx.globalAlpha = 0.7 * (1 - k); ctx.strokeStyle = col; ctx.lineWidth = 2.2 / zs;
      ctx.beginPath(); ctx.ellipse(ac.park.x, ac.park.y, spec.span * (0.4 + k * 0.8), spec.span * (0.4 + k * 0.8), 0, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }
}

/** Борта потока рейсов: тот же силуэт, что у самолётов с вызовами, но без цвета приоритета */
export function drawTrafficLayer(f0: Frame, layer: 'ground' | 'air', sim: AirTraffic | undefined) {
  const { ctx, theme, scene, zs, now, inView } = f0;
  if (!sim) return;
  const k = scene.marked ? SVO_UNITS_PER_M : Math.max(0.25, 0.78 * scene.k);
  const u = scene.marked ? 0.3 : 1;
  for (const f of sim.flights) {
    if (f.phase === 'GONE') continue;
    const spec = aircraftSpec(f.type, k);
    const airborne = f.scale > 1.04;
    if ((layer === 'air') !== airborne) continue;
    if (!inView(f.x, f.y, spec.span * f.scale + 20)) continue;
    const tiny = spec.length * f.scale * zs < 22;
    const moving = f.phase !== 'PARKED';
    const lift = f.scale - 1;
    ctx.save();
    // дым шин в первые секунды пробега
    if (f.phase === 'ROLL' && f.alpha === 1) {
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = theme === 'dark' ? '#cbd5e1' : '#64748b';
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.arc(f.x - Math.cos(f.heading) * (3 + i * 5) * u, f.y - Math.sin(f.heading) * (3 + i * 5) * u, (1.6 + i * 0.9) * u, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    if (lift > 0.02) drawAircraft(ctx, spec, f.x + (5 + lift * 14) * u, f.y + (7 + lift * 18) * u, f.heading, 1 + lift * 0.25, { fill: '#000000', stroke: '#000000', alpha: 0.28 * f.alpha / (1 + lift), lineScale: u, plain: true });
    // идущий борт слегка подсвечен: на общем плане его видно среди стоящих
    if (moving && !airborne) {
      ctx.globalAlpha = 0.2 * f.alpha;
      ctx.fillStyle = theme === 'dark' ? '#7dd3fc' : '#0284c7';
      ctx.beginPath();
      ctx.arc(f.x, f.y, spec.span * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    drawAircraft(ctx, spec, f.x, f.y, f.heading, f.scale, {
      fill: theme === 'dark' ? '#eef2f8' : '#ffffff',
      stroke: theme === 'dark' ? '#6b7c92' : '#334155',
      livery: '#1e3a8a',
      alpha: f.alpha,
      lightsT: tiny ? undefined : now + f.id * 211,
      lineScale: u,
      plain: tiny
    });
    ctx.restore();
  }
}
