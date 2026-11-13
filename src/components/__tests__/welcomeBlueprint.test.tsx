import { describe, it, expect } from 'vitest';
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

  it('содержит полный логотип LineOps, чертёжные арты и 4 действия без рамок и без тестов', () => {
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

    expect(html).toContain('logo_lineops.png');
    expect(html).not.toContain('plane_ascii.png');
    expect(html).toContain('art_ssj.png');
    expect(html).toContain('LINEOPS BLUEPRINT');
    expect(html).toContain('Открыть метрики');
    expect(html).toContain('Поток вызовов');
    expect(html).toContain('Интеграции и API');
    expect(html).toContain('Инженерная презентация');
    expect(html).toContain('Перейти на карту перрона');

    // Проверка требований: отсутствие количества тестов и меток XI-Deck
    expect(html).not.toContain('TESTS PASS');
    expect(html).not.toContain('1103');
    expect(html).not.toContain('XI Deck');
    expect(html).not.toContain('XI BLUEPRINT');
  });
});
