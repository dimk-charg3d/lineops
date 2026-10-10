import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'fs';
import { runControlTestSuite, controlReportToMarkdown } from '../controlTests';

describe('Контрольные тесты конкурсного задания', () => {
  const report = runControlTestSuite();

  it('проводит не менее 5 сценариев, включая внештатные условия', () => {
    expect(report.scenarios.length).toBeGreaterThanOrEqual(5);
  });

  for (const scenario of report.scenarios) {
    it(`сценарий «${scenario.name}» проходит все проверки`, () => {
      const failed = scenario.checks.filter(c => !c.pass).map(c => `${c.name}: ${c.details}`);
      expect(failed).toEqual([]);
    });
  }

  it('система не назначает сотрудника дольше другого доступного (100% аудита)', () => {
    expect(report.comparison.auditPassPct).toBe(100);
  });

  it('прогон воспроизводим (фиксированный seed)', () => {
    const again = runControlTestSuite();
    expect(again.comparison).toEqual(report.comparison);
  });

  // `npm run report` сохраняет таблицы результатов для пояснительной записки
  if (process.env.WRITE_REPORT) {
    it('сохраняет отчет', () => {
      writeFileSync('docs/Результаты_контрольных_тестов.md', controlReportToMarkdown(report));
    });
  }
});
