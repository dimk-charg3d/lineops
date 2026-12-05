import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'fs';
import { runControlTestSuite, controlReportToMarkdown, contentionSweep, sweepsToMarkdown, SWEEP_CASES } from '../controlTests';

describe('Контрольные тесты диспетчеризации', () => {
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

  it('допуски: система назначает только допущенных, «бумажный» выбор бывает недопустим', () => {
    const rated = report.scenarios.filter(sc => sc.admissibility);
    expect(rated.length).toBeGreaterThanOrEqual(4);
    expect(rated.every(sc => sc.pass)).toBe(true);
    expect(report.admissibility.sample).toBeGreaterThan(0);
    expect(report.admissibility.intuitiveInadmissible).toBeGreaterThan(0);
    expect(report.admissibility.intuitiveInadmissible).toBeLessThanOrEqual(report.admissibility.sample);
  });

  // Цифры закреплены: случайно сдвинуть их нельзя. 15.10.2026 «интуитивный» ETA
  // снизился с 4.16 до 3.75: маршрут из середины ребра теперь идёт к нужному
  // концу ребра, а не к ближайшему узлу на соседней дороге.
  // 21.10.2026 модель Шереметьево пересобрана по OpenStreetMap (39 стоянок, настоящие
  // расстояния по дорогам вместо вписанных руками): ETA стали честными и выросли,
  // доля прибытий в 15 минут — 97% у системы против 95.7% у интуитивного выбора.
  // 26.10.2026 полная модель: 119 стоянок вместо 39 и сеть служебных дорог OSM вместо схемы.
  // Назначений в выборке 484; прямая «на глаз» сильнее расходится с дорогами: 7.2 мин против 4.87,
  // в 15 минут 93.6% против 98.8%. Документы с прежними цифрами пересчитываются отдельно.
  // 02.11.2026 официальная схема АО «МАШ»: другие дороги, стоянки и места баз. Назначений 576:
  // 3.95 мин у системы против 5.2 у интуитивного выбора, в 15 минут 99.8% против 97%.
  // 06.11.2026 МТК как в жизни: пеший переезжает поездом (~4.6 мин вместо ~26 мин пешком),
  // машина в тоннель не едет. 3.92 мин против 5.16, в 15 минут 100% против 97.2%.
  it('цифры сравнения с интуитивным выбором закреплены', () => {
    // 25 ноября в ТЗ было 5.16; после правки скорости в тоннеле и каскада AOG
    // актуальная воспроизводимая цифра — 4.8 (проверено на живом ядре 2026-12-05).
    expect(report.comparison.intuitiveAvgEta).toBe(4.8);
    expect(report.comparison.systemAvgEta).toBe(3.43);
    expect(report.comparison.sample).toBe(576);
  });

  it('прогон воспроизводим (фиксированный seed)', () => {
    const again = runControlTestSuite();
    expect(again.comparison).toEqual(report.comparison);
  }, 30_000);

  // `npm run report` сохраняет таблицы результатов для пояснительной записки
  if (process.env.WRITE_REPORT) {
    it('сохраняет отчет', { timeout: 120_000 }, () => {
      const sweeps = SWEEP_CASES.map(c => ({ title: c.title, sweep: contentionSweep(c.queues, c.size, c.staff) }));
      writeFileSync('docs/presentation_xi/build/slide_eta.json', JSON.stringify(report.comparison.pairs));
      writeFileSync('docs/contest/Результаты_контрольных_тестов.md', controlReportToMarkdown(report) + '\n' + sweepsToMarkdown(sweeps));
    });
  }
});
