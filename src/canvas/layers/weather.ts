/** Погода и ночь поверх всей карты, в экранных координатах */
import { DayPart, WeatherMode } from '../../types/index';

export function drawWeather(ctx: CanvasRenderingContext2D, weatherMode: WeatherMode | undefined, dayPart: DayPart | undefined, now: number) {
  if (weatherMode && weatherMode !== 'CLEAR') {
    ctx.save();
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    if (weatherMode === 'BLIZZARD') {
      ctx.fillStyle = '#ffffff';
      const windOffset = (now * 0.15) % w;
      ctx.globalAlpha = 0.75;
      for (let i = 0; i < 180; i++) {
        const fx = ((Math.sin(now / 800 + i * 17) * 0.5 + 0.5) * w + windOffset + i * 20) % w;
        const fy = (now * 0.12 + i * 23) % h;
        ctx.beginPath();
        ctx.arc(fx, fy, 1.0 + (i % 3) * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(224, 242, 254, 0.08)';
      ctx.fillRect(0, 0, w, h);
    } else if (weatherMode === 'RAIN') {
      ctx.strokeStyle = '#7dd3fc';
      ctx.lineWidth = 1.2;
      ctx.globalAlpha = 0.5;
      for (let i = 0; i < 80; i++) {
        const rx = (i * 37 + now * 0.2) % w;
        const ry = (i * 53 + now * 0.6) % h;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - 3, ry + 12 + (i % 5) * 4);
        ctx.stroke();
      }
    } else if (weatherMode === 'FOG') {
      const drift = Math.sin(now / 4000) * w * 0.05;
      const fog = ctx.createRadialGradient(w / 2 + drift, h / 2, Math.min(w, h) * 0.15, w / 2 + drift, h / 2, Math.max(w, h) * 0.65);
      fog.addColorStop(0, 'rgba(203, 213, 225, 0.10)');
      fog.addColorStop(1, 'rgba(203, 213, 225, 0.42)');
      ctx.fillStyle = fog;
      ctx.fillRect(0, 0, w, h);
    } else if (weatherMode === 'ICE') {
      ctx.fillStyle = 'rgba(125, 211, 252, 0.08)';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#e0f2fe';
      for (let i = 0; i < 40; i++) {
        ctx.globalAlpha = ((Math.sin(now / 600 + i * 1.7) + 1) / 2) * 0.7;
        ctx.fillRect((i * 97.3) % w, (i * 61.7) % h, 2, 2);
      }
    }
    ctx.restore();
  }
  if (dayPart === 'NIGHT') {
    ctx.save();
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.7);
    g.addColorStop(0, 'rgba(3, 7, 18, 0.35)');
    g.addColorStop(1, 'rgba(2, 6, 23, 0.75)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }
}
