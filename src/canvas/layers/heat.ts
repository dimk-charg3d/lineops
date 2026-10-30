/** Тепловая карта: поле жара под стоянками по вызовам смены */
import type { MutableRefObject } from 'react';
import { OtoTask } from '../../types/index';
import { callCounts, computeStandHeat, heatRgba } from '../../services/standHeat';
import { FIELD_H, FIELD_W, MapScene } from '../../services/mapScene';
import type { Frame } from '../frame';

/** Поле жара сцены, нарисованное в маленький холст: на карту растягивается со сглаживанием */
export type HeatImage = { scene: MapScene; key: string; canvas: HTMLCanvasElement | null; heat: Record<string, number>; calls: number } | null;

export function drawHeat(f: Frame, tasks: OtoTask[], heatImageRef: MutableRefObject<HeatImage>) {
  const { ctx, scene } = f;
    let hi = heatImageRef.current;
    // Жар по настоящим вызовам смены: поле пересобирается, когда их стало больше (раз на вызов, не на кадр)
    const counts = callCounts(tasks);
    const key = Object.entries(counts).map(([k, v]) => `${k}:${v}`).sort().join(',');
    if (!hi || hi.scene !== scene || hi.key !== key) {
      const asStands = scene.stands.map(st => ({ id: st.id, label: st.label, complex: 'NORTH' as never, x: st.x / FIELD_W * 100, y: st.y / FIELD_H * 100, aircraftType: st.aircraftType }));
      const rw = scene.runways.map(r => ({ a: { x: r.a.x / FIELD_W * 100, y: r.a.y / FIELD_H * 100 }, b: { x: r.b.x / FIELD_W * 100, y: r.b.y / FIELD_H * 100 } }));
      const heat = computeStandHeat(asStands, rw, 96, 67, counts);
      const cv = document.createElement('canvas');
      cv.width = heat.field.cols; cv.height = heat.field.rows;
      const cx = cv.getContext('2d');
      if (cx) {
        const img = cx.createImageData(cv.width, cv.height);
        heat.field.cells.forEach((v, i) => {
          const [r, g, b, a] = heatRgba(v, 0.62);
          img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = Math.round(a * 255 * (v < 0.04 ? v / 0.04 : 1));
        });
        cx.putImageData(img, 0, 0);
      }
      hi = { scene, key, canvas: cx ? cv : null, heat: heat.byStand, calls: heat.observedCalls };
      heatImageRef.current = hi;
    }
    if (hi.canvas) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(hi.canvas, 0, 0, FIELD_W, FIELD_H);
      ctx.restore();
    }
}
