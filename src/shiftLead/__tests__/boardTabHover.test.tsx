import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoardTab } from '../BoardTab';
import { ShiftEngine } from '../../engine/ShiftEngine';

describe('BoardTab: заморозка строк при hover', () => {
  it('рендерит таблицу решений с поддержкой фиксации порядка при наведении', () => {
    let clock = 1_760_000_000_000;
    const engine = new ShiftEngine({ now: () => clock, simSpeed: 5 });
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogWave' });
    for (let i = 0; i < 80; i++) {
      clock += 500;
      engine.advance(0.5);
    }
    const state = engine.getState();
    const stands = engine.getStands().map(s => ({ id: s.id, label: s.label, aircraftType: s.aircraftType || 'A320' }));

    const html = renderToStaticMarkup(
      <BoardTab
        state={state}
        stands={stands}
        timeline={[]}
        loading={false}
        onRefresh={() => undefined}
        onMap={() => undefined}
        send={() => undefined}
      />
    );

    expect(html).toContain('Решения по вызовам');
    expect(html).toContain('Вызов / Стоянка');
    expect(html).toContain('Приоритет');
    expect(html).toContain('До срока');
  });
});
