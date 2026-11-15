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
    expect(html).toContain('plane_ascii.png');
    expect(html).toContain('art_ssj.png');
    expect(html).toContain('/home/charg3d/AEROFLOT_AND_PERVYE_ARE_THE_BEST');
    expect(html).toContain('прод жив');
    expect(html).toContain('b2b saas sixseven');
    expect(html).toContain('Открыть метрики');
    expect(html).toContain('Поток вызовов');
    expect(html).toContain('Интеграции и API');
    expect(html).toContain('Презентация');
    expect(html).toContain('Перейти на карту перрона');
    expect(html).toContain('Лицейское Братство');
    expect(html).toContain('made by::charg3d');
    expect(html).toContain('АЛГОС КУН-МАНКРЕСА');
    expect(html).toContain('СВОЙ ПРОТОКОЛ СВЯЗИ');
    expect(html).toContain('МЕТРИКИ');
    expect(html).toContain('CI/CD');
    expect(html).toContain('ПРИЛОЖЕНИЕ');

    // Удалённый чекбокс автооткрытия
    expect(html).not.toContain('Не открывать чертёж при запуске');

    // Проверка требований: отсутствие количества тестов и меток XI-Deck
    expect(html).not.toContain('TESTS PASS');
    expect(html).not.toContain('1103');
    expect(html).not.toContain('XI Deck');
    expect(html).not.toContain('XI BLUEPRINT');
  });

  it('сохраняет флаг закрытия в localStorage при вызове перехода ролей', async () => {
    const store: Record<string, string> = {};
    const mockStorage = {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => { store[key] = String(val); },
      removeItem: (key: string) => { delete store[key]; },
      clear: () => {}
    };
    Object.defineProperty(globalThis, 'localStorage', { value: mockStorage, writable: true, configurable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: mockStorage, writable: true, configurable: true });
    Object.defineProperty(globalThis, 'window', {
      value: {
        location: { hash: '', pathname: '/', search: '', reload: () => {} },
        history: { replaceState: () => {} }
      },
      writable: true,
      configurable: true
    });

    const { openRoleUi } = await import('../../shiftLead/focus');
    openRoleUi('DISPATCHER');
    expect(store['lineops.hide_blueprint_guide']).toBe('1');
    expect(store['lineops.splash']).toBe('1');
  });
});
