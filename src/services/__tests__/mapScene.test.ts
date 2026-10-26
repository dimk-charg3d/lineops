import { describe, expect, it } from 'vitest';
import { buildCustomScene, buildSvoScene, labelCandidates, placeLabel, rectOf, rectsOverlap, shortAircraft, SVO_MARKER_K, terminalLabelWidth } from '../mapScene';
import { DEFAULT_CUSTOM_CONNECTIONS, DEFAULT_CUSTOM_ELEMENTS, SVO_STANDS } from '../../constants';
import { AIRFIELD_PRESETS } from '../../constants/airfieldPresets';
import { KATL_CONNECTIONS, KATL_ELEMENTS } from '../../constants/airports/katl';

describe('сцена карты', () => {
  it('Шереметьево вписывается по объектам: поле 1000 × 700 не показывается целиком', () => {
    const s = buildSvoScene();
    expect(s.stands.length).toBe(SVO_STANDS.length);
    expect(s.stands.length).toBeGreaterThanOrEqual(30);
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

  it('стоянки Шереметьево — разметка в масштабе: курс, линия заруливания к носу, борта не слипаются', () => {
    const s = buildSvoScene();
    expect(s.marked).toBe(true);
    expect(s.aprons.length).toBeGreaterThan(0);
    expect(s.taxiways.length).toBeGreaterThan(50);
    for (const st of s.stands) {
      expect(st.heading, st.label).toBeTypeOf('number');
      expect(st.lead!.length, st.label).toBeGreaterThanOrEqual(2);
      // нос — конец линии заруливания, впереди центра борта по курсу на полфюзеляжа (19 или 33 м = 4.75 или 8.25 ед.)
      const nose = st.lead![st.lead!.length - 1];
      const d = Math.hypot(nose.x - st.x, nose.y - st.y);
      expect(d, st.label).toBeGreaterThan(4);
      expect(d, st.label).toBeLessThan(9);
      expect(((nose.x - st.x) * Math.cos(st.heading!) + (nose.y - st.y) * Math.sin(st.heading!)) / d, st.label).toBeGreaterThan(0.99);
    }
    // центры бортов не ближе 12 м (3 ед.): два места одной разметки — одна стоянка
    for (let i = 0; i < s.stands.length; i++) for (let j = i + 1; j < s.stands.length; j++) {
      expect(Math.hypot(s.stands[i].x - s.stands[j].x, s.stands[i].y - s.stands[j].y), `${s.stands[i].label}–${s.stands[j].label}`).toBeGreaterThan(3);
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

describe('плашки стоянок и плотность', () => {
  it('готовые схемы рисуются как раньше: множитель 1, высота 34; у Шереметьево разметка вместо плашек и значки мельче', () => {
    const svo = buildSvoScene();
    expect(svo.marked).toBe(true);
    expect(svo.k).toBe(SVO_MARKER_K);
    for (const st of svo.stands) expect(st.k).toBe(SVO_MARKER_K);
    for (const p of AIRFIELD_PRESETS) {
      for (const st of buildCustomScene(p.elements, p.connections).stands) expect([st.k, st.h], `${p.id} ${st.label}`).toEqual([1, 34]);
    }
  });

  it('Атланта: сотни гейтов вплотную — плашки сжаты пропорционально расстоянию до соседей', () => {
    const { stands } = buildCustomScene(KATL_ELEMENTS, KATL_CONNECTIONS);
    expect(stands.length).toBeGreaterThanOrEqual(192);
    const k = stands[0].k;
    expect(k).toBeLessThan(0.6);
    expect(k).toBeGreaterThanOrEqual(0.2);
    for (const st of stands) {
      expect(st.k).toBe(k);
      expect(st.h).toBeCloseTo(34 * k, 6);
    }
    // плашки не слипаются: на 198 гейтов — единичные касания у концов улиц
    let overlaps = 0;
    for (let i = 0; i < stands.length; i++) for (let j = i + 1; j < stands.length; j++) {
      if (rectsOverlap(rectOf(stands[i]), rectOf(stands[j]))) overlaps++;
    }
    expect(overlaps).toBeLessThanOrEqual(8);
  });
});
