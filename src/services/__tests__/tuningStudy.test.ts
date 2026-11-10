/**
 * Подбор параметров ядра на целых сменах. Обычный прогон тестов проверяет
 * только воспроизводимость; полный отчёт — WRITE_STUDY=1 (npm run study),
 * пишет docs/economics/Подбор_параметров.md.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { runShift, compare, LOADS, STUDIES, Comparison } from '../tuningStudy';

const WRITE = !!process.env.WRITE_STUDY;
const ONLY = process.env.STUDY_ONLY?.split(',');
const SEEDS = Array.from({ length: Number(process.env.STUDY_SEEDS) || 48 }, (_, i) => 1000 + i);

describe('подбор параметров: стенд', () => {
  it('смена воспроизводима: тот же seed — тот же результат', () => {
    const load = { ...LOADS[1], hours: 1 };
    expect(runShift(load, 7)).toEqual(runShift(load, 7));
  }, 60_000);

  it.runIf(WRITE)('полный отчёт', () => {
    const f1 = (v: number) => (Number.isFinite(v) ? (Math.round(v * 10) / 10).toFixed(1) : '—');
    const f2 = (v: number) => (Number.isFinite(v) ? (Math.round(v * 100) / 100).toFixed(2) : '—');
    const delta = (d: { mean: number; ci: number }, fmt: (v: number) => string, better: 'up' | 'down') => {
      if (!Number.isFinite(d.mean) || (d.mean === 0 && d.ci === 0)) return '—';
      const sign = d.mean > 0 ? '+' : '';
      const sig = Math.abs(d.mean) > d.ci;
      const good = better === 'up' ? d.mean > 0 : d.mean < 0;
      const mark = !sig ? ' (шум)' : good ? ' лучше' : ' хуже';
      return `${sign}${fmt(d.mean)} ± ${fmt(d.ci)}${mark}`;
    };
    const lines: string[] = [
      '# Подбор параметров ядра назначения',
      '',
      'Сгенерировано командой `npm run study` (`src/services/tuningStudy.ts`). Рассуждение и выводы — в [METRICS_RATIONALE.md](METRICS_RATIONALE.md).',
      '',
      `Каждая строка — ${SEEDS.length} смен по 4 часа на настоящем движке (ShiftEngine) и графе SVO, со случайным потоком вызовов из каталога (10% — AOG). У всех вариантов одни и те же смены (одинаковые seed), поэтому разница с выбранным значением считается попарно: «± » — полуширина 95% доверительного интервала, «(шум)» — разница меньше интервала, то есть неотличима от случайной.`,
      '',
      'Прибытие считается от создания вызова, включая ожидание в очереди, до прибытия всей бригады. Вызовы последних 30 минут прогона не учитываются.',
      ''
    ];
    const bases = new Map(LOADS.map(load => [load.id, SEEDS.map(s => runShift(load, s))]));
    const sections: string[] = [];
    for (const study of STUDIES.filter(x => !ONLY || ONLY.includes(x.id))) {
      const head = lines.length;
      lines.push(`## ${study.title}`, '', study.question, '');
      for (const load of LOADS) {
        const base = bases.get(load.id)!;
        const rows: Comparison[] = compare(load, study.configs, SEEDS, base);
        lines.push(`${load.label}:`, '',
          '| Вариант | ≤ 15 мин, % | Δ к выбранному, п.п. | Среднее прибытие, мин | Δ, мин | P95, мин | AOG ≤ 15 мин, % | Переброски / каскады / перестановки за смену | Неравномерность нагрузки |',
          '|---|---|---|---|---|---|---|---|---|');
        for (const r of rows) {
          const m = r.mean;
          lines.push(`| ${r.config.label} | ${f1(m.slaPct)} | ${delta(r.diff.slaPct, f1, 'up')} | ${f2(m.meanArrival)} | ${delta(r.diff.meanArrival, f2, 'down')} | ${f1(m.p95Arrival)} | ${f1(m.aogSlaPct)} | ${f1(m.reassigns)} / ${f1(m.cascades)} / ${f1(m.repositions)} | ${f2(m.loadCv)} |`);
        }
        lines.push('');
      }
      sections.push(lines.splice(head).join('\n'));
    }
    // STUDY_OUT — другой файл отчёта: разделы можно считать параллельно и потом собрать
    const file = process.env.STUDY_OUT ? new URL(`file://${process.env.STUDY_OUT}`) : new URL('../../../docs/economics/Подбор_параметров.md', import.meta.url);
    if (!ONLY) { writeFileSync(file, [...lines, ...sections].join('\n')); return; }
    // STUDY_ONLY=id1,id2: заменить или добавить только эти разделы в готовом отчёте
    const parts = readFileSync(file, 'utf8').split(/\n(?=## )/);
    for (const sec of sections) {
      const title = sec.split('\n')[0];
      const at = parts.findIndex(x => x.split('\n')[0] === title);
      if (at >= 0) parts[at] = sec.trimEnd() + '\n'; else parts.push(sec.trimEnd() + '\n');
    }
    writeFileSync(file, parts.join('\n'));
  }, 3_600_000);
});
