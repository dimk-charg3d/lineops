import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EngineerPhone } from '../EngineerPhone';
import type { Worker } from '../../types';

describe('EngineerPhone', () => {
  const mockWorker: Worker = {
    id: 'w-b1-01',
    name: 'Иванов И.И.',
    category: 'ENGINES_AIRFRAME',
    categoryCode: 'B1',
    status: 'FREE_STATIONARY',
    baseId: 'pto-1',
    vehicle: 'PEDESTRIAN',
    x: 100,
    y: 200
  };

  it('рендерит корпус Android со строкой состояния, punch-hole камерой и кнопкой окна 412×915', () => {
    const html = renderToStaticMarkup(
      <EngineerPhone
        workers={[mockWorker]}
        tasks={[]}
        notifications={[]}
        workerId="w-b1-01"
        simClockSec={36000}
        manualAck={false}
        onToggleManualAck={() => {}}
        onRespond={() => {}}
        onSelectWorker={() => {}}
        onClose={() => {}}
      />
    );

    expect(html).toContain('5G');
    expect(html).toContain('Камера: клик откроет окно-телефон');
    expect(html).toContain('Открыть в окне телефона (412×915)');
    expect(html).toContain('Навигация Android: клик или двойной клик откроет окно-телефон');
    expect(html).toContain('Alt+двойной клик — сбросить позицию');
    expect(html).toContain('Иванов И.И.');
  });
});
