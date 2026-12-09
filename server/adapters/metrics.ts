// Prometheus text-format metrics without a client library: counters + gauges read at scrape time.
// Labels never carry call ids or text (cardinality and privacy).

import type { Metrics } from '../application/ports';

type Labels = Record<string, string | undefined>;

const key = (name: string, labels: Labels) => {
  const l = Object.entries(labels)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, '_')}"`)
    .join(',');
  return l ? `${name}{${l}}` : name;
};

export class PromMetrics implements Metrics {
  private readonly counters = new Map<string, number>();
  private readonly gauges = new Map<string, () => number>();

  inc(name: string, labels: Labels = {}, by = 1) {
    const k = key(name, labels);
    this.counters.set(k, (this.counters.get(k) ?? 0) + by);
  }

  gauge(name: string, labels: Labels, read: () => number) {
    this.gauges.set(key(name, labels), read);
  }

  render(): string {
    const lines: string[] = [];
    const typed = new Set<string>();
    const emit = (k: string, v: number, type: string) => {
      const name = k.split('{')[0];
      if (!typed.has(name)) lines.push(`# TYPE ${name} ${type}`), typed.add(name);
      lines.push(`${k} ${v}`);
    };
    for (const [k, v] of [...this.counters].sort()) emit(k, v, 'counter');
    for (const [k, read] of [...this.gauges].sort(([a], [b]) => a.localeCompare(b))) emit(k, read(), 'gauge');
    return lines.join('\n') + '\n';
  }
}
