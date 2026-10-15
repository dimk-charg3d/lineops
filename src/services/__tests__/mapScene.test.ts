import { describe, expect, it } from 'vitest';
import { buildCustomScene, buildSvoScene, labelCandidates, placeLabel, rectOf, rectsOverlap, shortAircraft, terminalLabelWidth } from '../mapScene';
import { DEFAULT_CUSTOM_CONNECTIONS, DEFAULT_CUSTOM_ELEMENTS } from '../../constants';

describe('сцена карты', () => {
  it('Шереметьево вписывается по объектам: поле 1000 × 700 не показывается целиком', () => {
    const s = buildSvoScene();
    expect(s.stands.length).toBe(17);
    expect(s.bounds.w).toBeLessThan(1000);
    expect(s.bounds.h).toBeLessThan(680);
    // Все стоянки и базы внутри границ
    for (const o of [...s.stands, ...s.facilities]) {
      const r = rectOf(o);
      expect(r.x).toBeGreaterThanOrEqual(s.bounds.x);
      expect(r.y).toBeGreaterThanOrEqual(s.bounds.y);
      expect(r.x + r.w).toBeLessThanOrEqual(s.bounds.x + s.bounds.w);
      expect(r.y + r.h).toBeLessThanOrEqual(s.bounds.y + s.bounds.h);
    }
  });

  it('плашки соседних стоянок не накладываются', () => {
    const { stands } = buildSvoScene();
    for (const a of stands) for (const b of stands) {
      if (a.id !== b.id) expect(rectsOverlap(rectOf(a), rectOf(b))).toBe(false);
    }
  });

  it('подписи терминалов не закрывают стоянки и базы', () => {
    const s = buildSvoScene();
    const blockers = [...s.stands, ...s.facilities].map(rectOf);
    for (const t of s.terminals) {
      if (!t.labelAt) continue;
      const w = terminalLabelWidth(t.name);
      const label = { x: t.labelAt.x - w / 2, y: t.labelAt.y - 7, w, h: 14 };
      for (const b of blockers) expect(rectsOverlap(label, b), `${t.name}`).toBe(false);
    }
  });

  it('свой полигон: размеры объектов из схемы, дороги по связям', () => {
    const s = buildCustomScene(DEFAULT_CUSTOM_ELEMENTS, DEFAULT_CUSTOM_CONNECTIONS);
    expect(s.stands).toHaveLength(6);
    expect(s.facilities.map(f => f.kind).sort()).toEqual(['DUTY', 'HANGAR', 'PARKING']);
    expect(s.roads).toHaveLength(DEFAULT_CUSTOM_CONNECTIONS.length);
    expect(s.runways[0].name).toContain('06L');
  });

  it('пустой полигон показывает всё поле', () => {
    expect(buildCustomScene([], []).bounds).toEqual({ x: 0, y: 0, w: 1000, h: 700 });
  });
});

describe('раскладка подписей', () => {
  const anchor = { x: 100, y: 100, w: 40, h: 20 };

  it('без помех подпись встаёт снизу', () => {
    const spot = placeLabel(labelCandidates(anchor, 50, 14), []);
    expect(spot.y).toBeGreaterThan(anchor.y + anchor.h);
  });

  it('снизу занято — подпись уходит туда, где свободно', () => {
    const below = { x: 80, y: 122, w: 80, h: 30 };
    const spot = placeLabel(labelCandidates(anchor, 50, 14), [below]);
    expect(rectsOverlap(spot, below)).toBe(false);
  });

  it('свободного места нет — подпись всё равно остаётся (наименьшее наложение)', () => {
    const wall = { x: 0, y: 0, w: 400, h: 400 };
    const spot = placeLabel(labelCandidates(anchor, 50, 14), [wall]);
    expect(spot).toBeTruthy();
  });
});

it('короткие названия типов ВС', () => {
  expect(shortAircraft('Airbus A320-200')).toBe('A320-200');
  expect(shortAircraft('Superjet 100')).toBe('SSJ 100');
  expect(shortAircraft(undefined)).toBe('A320');
});
