/**
 * Метрики сервера в текстовом формате Prometheus (GET /api/metrics).
 * Без зависимостей: счётчики, гистограммы и значения, которые считаются в
 * момент запроса (смены, подключения, память).
 *
 * Метки — только из короткого известного списка (маршрут, тип команды, код
 * отказа): идентификаторы людей и вызовов в метки не попадают.
 */

const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

const labelKey = labels => Object.keys(labels).sort().map(k => `${k}="${String(labels[k]).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`).join(',');
const withLabels = (name, key) => key ? `${name}{${key}}` : name;

export class Metrics {
  constructor() {
    /** @type {Map<string, { type: string, help: string, values: Map<string, any>, buckets?: number[] }>} */
    this.series = new Map();
    /** @type {Array<() => Array<[string, string, string, number, object?]>>} */
    this.collectors = [];
  }

  #get(name, type, help, buckets) {
    let s = this.series.get(name);
    if (!s) { s = { type, help, values: new Map(), buckets }; this.series.set(name, s); }
    return s;
  }

  inc(name, help, labels = {}, by = 1) {
    const s = this.#get(name, 'counter', help);
    const k = labelKey(labels);
    s.values.set(k, (s.values.get(k) ?? 0) + by);
  }

  observe(name, help, labels, value, buckets = DURATION_BUCKETS) {
    const s = this.#get(name, 'histogram', help, buckets);
    const k = labelKey(labels);
    let h = s.values.get(k);
    if (!h) { h = { counts: new Array(buckets.length).fill(0), sum: 0, count: 0 }; s.values.set(k, h); }
    for (let i = 0; i < buckets.length; i++) if (value <= buckets[i]) h.counts[i]++;
    h.sum += value;
    h.count++;
  }

  /** Значения, которые считаются при каждом запросе метрик: [имя, тип, описание, значение, метки?] */
  collect(fn) { this.collectors.push(fn); }

  /** Текущее значение счётчика (для тестов и /api/health) */
  value(name, labels = {}) {
    return this.series.get(name)?.values.get(labelKey(labels)) ?? 0;
  }

  render() {
    const out = [];
    const head = (name, type, help) => { out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`); };
    for (const [name, s] of this.series) {
      head(name, s.type, s.help);
      for (const [k, v] of s.values) {
        if (s.type !== 'histogram') { out.push(`${withLabels(name, k)} ${v}`); continue; }
        s.buckets.forEach((b, i) => out.push(`${name}_bucket{${k ? k + ',' : ''}le="${b}"} ${v.counts[i]}`));
        out.push(`${name}_bucket{${k ? k + ',' : ''}le="+Inf"} ${v.count}`, `${withLabels(name + '_sum', k)} ${+v.sum.toFixed(6)}`, `${withLabels(name + '_count', k)} ${v.count}`);
      }
    }
    const gauges = new Map();
    for (const fn of this.collectors) {
      for (const [name, type, help, value, labels] of fn()) {
        if (!gauges.has(name)) { gauges.set(name, true); head(name, type, help); }
        out.push(`${withLabels(name, labelKey(labels ?? {}))} ${value}`);
      }
    }
    return out.join('\n') + '\n';
  }
}

/** Метрики, которые никуда не идут (модули, запущенные без сервера) */
export const noopMetrics = { inc() {}, observe() {}, collect() {}, value: () => 0, render: () => '' };
