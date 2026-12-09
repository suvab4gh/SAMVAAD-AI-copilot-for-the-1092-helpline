// Load test: N simulated callers, each runs a full call (start -> complaint -> "yes" -> CONFIRMED).
// Needs a server in DEMO_MODE=1 (text input) with RATE_LIMIT_CALLS_PER_MIN raised above the call count.
//   npm run loadtest -- [baseUrl=http://localhost:3000] [concurrency=50] [calls=500]
// Measures the app itself (HTTP, WebSocket, state machine, SQLite), not the model servers:
// with real models, latency is dominated by STT/LLM and capacity by AI_MAX_CONCURRENT.

import WebSocket from 'ws';

const [base = 'http://localhost:3000', conc = '50', total = '500'] = process.argv.slice(2);
const concurrency = Number(conc);
const calls = Number(total);
const wsBase = base.replace(/^http/, 'ws');

const turns = []; // ms per WebSocket round trip
const errors = new Map();
const fail = (why) => errors.set(why, (errors.get(why) ?? 0) + 1);

async function oneCall() {
  const res = await fetch(`${base}/api/calls`, { method: 'POST', headers: { Origin: base } }).catch(() => null);
  if (!res?.ok) return fail(`start HTTP ${res?.status ?? 'network'}`);
  const { token } = await res.json();
  return new Promise((resolve) => {
    const ws = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(token)}`, { headers: { Origin: base } });
    const script = [
      { type: 'utterance', text: 'বেহালায় দুই মাস জল আসছে না' },
      { type: 'reply', text: 'হ্যাঁ' },
    ];
    let sentAt = 0;
    const timeout = setTimeout(() => done('timeout 30s'), 30_000);
    function done(why) {
      clearTimeout(timeout);
      if (why) fail(why);
      ws.terminate();
      resolve();
    }
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.type === 'ERROR') return done(`server: ${m.message}`);
      if (sentAt) turns.push(performance.now() - sentAt);
      if (m.state === 'CONFIRMED') return done();
      if (m.state === 'ESCALATED') return done(`unexpected ESCALATED/${m.reason}`);
      const next = script.shift(); // first STATE arrives on connect, then VERIFYING
      if (!next) return done('script ran out');
      sentAt = performance.now();
      ws.send(JSON.stringify(next));
    });
    ws.on('unexpected-response', (_q, r) => done(`ws HTTP ${r.statusCode}`));
    ws.on('error', () => done('ws error'));
  });
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? NaN;

const t0 = performance.now();
let started = 0;
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (started < calls) {
      started++;
      await oneCall();
    }
  }),
);
const secs = (performance.now() - t0) / 1000;
const s = turns.sort((a, b) => a - b);
const failed = [...errors.values()].reduce((a, b) => a + b, 0);

console.log(`calls ${calls}  concurrency ${concurrency}  wall ${secs.toFixed(1)}s  ->  ${((calls - failed) / secs).toFixed(0)} calls/s`);
console.log(`turn latency ms  p50 ${pct(s, 50).toFixed(1)}  p95 ${pct(s, 95).toFixed(1)}  p99 ${pct(s, 99).toFixed(1)}  max ${s.at(-1)?.toFixed(1)}`);
console.log(`failed ${failed}${failed ? '  ' + JSON.stringify(Object.fromEntries(errors)) : ''}`);
process.exitCode = failed ? 1 : 0;
