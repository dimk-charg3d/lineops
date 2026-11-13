import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WelcomeBlueprintModal } from '../WelcomeBlueprintModal';

describe('WelcomeBlueprintModal', () => {
  it('не рендерится, когда закрыт', () => {
    const html = renderToStaticMarkup(
      <WelcomeBlueprintModal
        isOpen={false}
        onClose={() => undefined}
        onRunFlow={() => undefined}
        onOpenMetrics={() => undefined}
        onOpenIntegration={() => undefined}
        onOpenPitch={() => undefined}
      />
    );
    expect(html).toBe('');
  });

  it('содержит чертёжный логотип LineOps, дизайнерский арт и 4 кнопки действий', () => {
    const html = renderToStaticMarkup(
      <WelcomeBlueprintModal
        isOpen={true}
        onClose={() => undefined}
        onRunFlow={() => undefined}
        onOpenMetrics={() => undefined}
        onOpenIntegration={() => undefined}
        onOpenPitch={() => undefined}
      />
    );

    expect(html).toContain('LineOps');
    expect(html).toContain('XI BLUEPRINT');
    expect(html).toContain('art_ssj.png');
    expect(html).toContain('Открыть метрики');
    expect(html).toContain('Поток вызовов');
    expect(html).toContain('Интеграции и API');
    expect(html).toContain('Презентация (XI Deck)');
    expect(html).toContain('Перейти на карту перрона');
  });
});
