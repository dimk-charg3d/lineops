import { describe, expect, it } from 'vitest';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { loadSvoOsmModel, SVO_OSM_NAME } from '../svoOsmModel';
import { buildCustomScene } from '../mapScene';

describe('запасная модель Шереметьево из OpenStreetMap', () => {
  it('открывается как своя схема: 119 стоянок, тоннель, ядро назначает по ней вызов', async () => {
    const m = await loadSvoOsmModel();
    expect(m.decor.name).toBe(SVO_OSM_NAME);
    expect(m.elements.filter(e => e.kind === 'STAND')).toHaveLength(119);
    expect(m.connections.some(c => c.kind === 'TUNNEL')).toBe(true);
    expect(buildCustomScene(m.elements, m.connections, m.decor).stands).toHaveLength(119);
    const e = new ShiftEngine({ now: () => 0, rand: () => 0.5, airfieldMode: 'CUSTOM', customElements: m.elements, customConnections: m.connections });
    expect(e.getStands()).toHaveLength(119);
  });
});

describe('смена, сохранённая на прежней модели', () => {
  it('не поднимается на новой карте: её координаты относятся к другой схеме', () => {
    const e = new ShiftEngine({ airfieldMode: 'SVO', now: () => 0, rand: () => 0.5 });
    e.dispatch({ type: 'SET_SPEED', speed: 3 });
    const snap = e.snapshot();
    snap.state.simClockSec = 5000;
    expect(ShiftEngine.restore(snap).getState().simClockSec).toBe(5000);
    const { svoScheme: _old, ...stale } = snap;
    expect(ShiftEngine.restore(stale).getState().simClockSec).toBe(0);
  });

  it('смена своей схемы остаётся, забывается только запомненная смена Шереметьево', () => {
    const e = new ShiftEngine({ now: () => 0, rand: () => 0.5 });
    const snap = e.snapshot();
    const { svoScheme: _old, ...stale } = { ...snap, state: { ...snap.state, airfieldMode: 'CUSTOM' as const, simClockSec: 77 }, airports: { SVO: snap.state as never } };
    const restored = ShiftEngine.restore(stale).snapshot();
    expect(restored.state.simClockSec).toBe(77);
    expect(restored.airports?.SVO).toBeUndefined();
  });
});
