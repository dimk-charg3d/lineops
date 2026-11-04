import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScenarioConfirmModal } from '../ScenarioConfirmModal';
import { describeScenario, scenarioNeedsConfirm } from '../scenarioList';

const render = (scenarioId: string, activeTasksCount: number) => renderToStaticMarkup(
  <ScenarioConfirmModal isOpen scenarioId={scenarioId} activeTasksCount={activeTasksCount} onConfirm={() => undefined} onCancel={() => undefined} />
);

describe('подтверждение сценария', () => {
  it('спрашивает, только когда есть что терять', () => {
    expect(scenarioNeedsConfirm('series', 0)).toBe(false);
    expect(scenarioNeedsConfirm('series', 2)).toBe(true);
    expect(scenarioNeedsConfirm('stop', 5)).toBe(false);
    expect(scenarioNeedsConfirm('reset', 0)).toBe(true);
  });

  it('кнопка на пустой панели показывает название, а не служебный код', () => {
    expect(describeScenario('series').label).toBe('Серия вызовов');
    const html = render('series', 0);
    expect(html).toContain('Серия вызовов');
    expect(html).not.toContain('«series»');
  });

  it('прямо говорит, что открытые вызовы уйдут в архив', () => {
    const html = render('hellish', 3);
    expect(html).toContain('<strong>3</strong>');
    expect(html).toContain('перенесены в архив смены');
    expect(render('hellish', 0)).not.toContain('в архив');
  });
});
