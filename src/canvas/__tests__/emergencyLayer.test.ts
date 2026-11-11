import { describe, it, expect, vi } from 'vitest';
import { drawEmergencyZone } from '../layers/emergency';
import type { Frame } from '../frame';

describe('drawEmergencyZone', () => {
  const createMockFrame = () => {
    const fillRect = vi.fn();
    const strokeRect = vi.fn();
    const save = vi.fn();
    const restore = vi.fn();
    const setTransform = vi.fn();
    const beginPath = vi.fn();
    const ellipse = vi.fn();
    const stroke = vi.fn();
    const fill = vi.fn();
    const arc = vi.fn();
    const setLineDash = vi.fn();

    const ctx = {
      canvas: { width: 1920, height: 1080 },
      fillRect,
      strokeRect,
      save,
      restore,
      setTransform,
      beginPath,
      ellipse,
      stroke,
      fill,
      arc,
      setLineDash,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineDashOffset: 0
    } as unknown as CanvasRenderingContext2D;

    const f: Frame = {
      ctx,
      T: {} as any,
      C: {} as any,
      theme: 'dark',
      scene: {} as any,
      zs: 1,
      md: 1,
      mk: 1,
      ks: (base: number) => base,
      now: 1000,
      dashOffset: 5,
      pctToLogical: (x: number, y: number) => ({ x: x * 10, y: y * 7 }),
      inView: () => true
    };

    return { f, ctx, fillRect, strokeRect, setTransform, save, restore };
  };

  it('zone ALL fills the entire canvas and draws border along edges instead of local rect', () => {
    const { f, fillRect, strokeRect, setTransform } = createMockFrame();

    drawEmergencyZone(f, { kind: 'ALL' }, 47, false);

    expect(setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 1920, 1080);
    expect(strokeRect).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number));
    const [x, y, w, h] = strokeRect.mock.calls[0];
    expect(w).toBeGreaterThan(1900);
    expect(h).toBeGreaterThan(1060);
  });

  it('zone NORTH fills bounded airfield area', () => {
    const { f, fillRect, strokeRect, setTransform } = createMockFrame();

    drawEmergencyZone(f, { kind: 'NORTH' }, 47, false);

    expect(setTransform).not.toHaveBeenCalled();
    expect(fillRect).toHaveBeenCalledWith(-20, -14, 1040, 47 * 7 - (-14));
    expect(strokeRect).toHaveBeenCalled();
  });
});
