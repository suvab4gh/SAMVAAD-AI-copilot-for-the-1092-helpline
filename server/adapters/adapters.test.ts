import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signCallToken, verifyCallToken } from './token';
import { redact } from './logger';
import { createHttpApp, isAllowedOrigin, rateLimiter } from './http';
import { parseClientMessage } from './ws';
import { SqliteCallRepository } from './sqliteCallRepository';
import { loadConfig } from '../config';

const SECRET = 'x'.repeat(32);

test('call tokens: round-trip, tamper, expiry, wrong secret', () => {
  const t = signCallToken('call-1', SECRET, 1000);
  assert.equal(verifyCallToken(t, SECRET, 2000), 'call-1');
  assert.equal(verifyCallToken(t, 'y'.repeat(32), 2000), null);
  assert.equal(verifyCallToken(t, SECRET, 1000 + 3 * 60 * 60 * 1000), null);
  const [p, s] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ cid: 'call-2', exp: 9e15 })).toString('base64url');
  assert.equal(verifyCallToken(`${forged}.${s}`, SECRET), null);
  assert.equal(verifyCallToken(p, SECRET), null);
});

test('redact: phone, Aadhaar (incl. Bengali digits), PAN, email; leaves ids alone', () => {
  const out = redact('call 9876543210 / +91 98765 43210? aadhaar 1234 5678 9012, ১২৩৪৫৬৭৮৯০১২, ABCDE1234F, a@b.in');
  assert.doesNotMatch(out, /9876543210|1234 5678|১২৩৪|ABCDE1234F|a@b\.in/);
  assert.equal(redact('callId=3f2c9a1e'), 'callId=3f2c9a1e');
});

test('origin check: same-origin by default, allowlist when configured', () => {
  assert.ok(isAllowedOrigin('http://localhost:3000', 'localhost:3000', []));
  assert.ok(!isAllowedOrigin('http://evil.test', 'localhost:3000', []));
  assert.ok(!isAllowedOrigin(undefined, 'localhost:3000', []));
  assert.ok(isAllowedOrigin('https://app.example.in', 'api.example.in', ['https://app.example.in']));
});

test('rate limiter: blocks after limit, resets after window', () => {
  const allow = rateLimiter(2, 1000);
  assert.ok(allow('ip', 0) && allow('ip', 1));
  assert.ok(!allow('ip', 2));
  assert.ok(allow('ip', 1001));
});

test('ws message validation', () => {
  const audio = Buffer.from('abc').toString('base64');
  assert.ok('input' in parseClientMessage(JSON.stringify({ type: 'utterance', audio, mimeType: 'audio/webm;codecs=opus' }), false));
  assert.ok('error' in parseClientMessage(JSON.stringify({ type: 'utterance', audio, mimeType: 'text/html' }), false));
  assert.ok('error' in parseClientMessage(JSON.stringify({ type: 'utterance', text: 'জল' }), false), 'text only in demo mode');
  assert.ok('input' in parseClientMessage(JSON.stringify({ type: 'reply', text: 'হ্যাঁ' }), true));
  assert.ok('error' in parseClientMessage(JSON.stringify({ type: 'admin' }), true));
  assert.ok('error' in parseClientMessage('{not json', true));
});

test('sqlite repo: save/load round-trip, upsert, purge', async () => {
  const repo = await SqliteCallRepository.open(':memory:');
  await repo.save({ id: 'a', state: 'UNVERIFIED', failures: 0, transcript: '', analysis: null }, { from: null, to: 'UNVERIFIED', action: 'created' });
  await repo.save({ id: 'a', state: 'VERIFYING', failures: 1, transcript: 'জল', analysis: null }, { from: 'UNVERIFIED', to: 'VERIFYING', action: 'ask_citizen' });
  assert.deepEqual(await repo.load('a'), { id: 'a', state: 'VERIFYING', failures: 1, transcript: 'জল', analysis: null });
  assert.equal(await repo.load('missing'), null);
  const ev = await repo.events('a');
  assert.deepEqual(ev.map((e) => `${e.from}>${e.to}:${e.action}`), ['null>UNVERIFIED:created', 'UNVERIFIED>VERIFYING:ask_citizen']);
  assert.match(ev[0].at, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  await repo.ping();
  assert.equal(await repo.purgeOlderThan(30), 0);
  await repo.close();
});

test('config: production refuses mocks and weak secrets; dev defaults are safe', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /SESSION_SECRET/);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', SESSION_SECRET: SECRET }), /mock/);
  assert.throws(() => loadConfig({ DEFAULT_LANGUAGE: 'xx-IN' }), /language pack/);
  assert.throws(() => loadConfig({ LLM_PROVIDER: 'openai-compatible' }), /LLM_BASE_URL/);
  const dev = loadConfig({});
  assert.equal(dev.language, 'bn-IN');
  assert.equal(dev.demoMode, true);
  const prod = loadConfig({
    NODE_ENV: 'production',
    SESSION_SECRET: SECRET,
    LLM_PROVIDER: 'openai-compatible', LLM_BASE_URL: 'http://ollama:11434/v1/', LLM_MODEL: 'llama3.1:8b',
    STT_PROVIDER: 'openai-compatible', STT_BASE_URL: 'http://stt:8000/v1', STT_MODEL: 'whisper',
  });
  assert.equal(prod.demoMode, false);
  assert.equal(prod.llm.baseUrl, 'http://ollama:11434/v1');
});

// Contract test: a fake OpenAI-compatible server (what Ollama / vLLM / Speaches expose) checks our wire format.
test('openai-compatible adapters: request shape and response parsing', async () => {
  const { createServer } = await import('node:http');
  const { OpenAICompatibleAnalyzer, OpenAICompatibleSTT } = await import('./openaiCompatible');
  const seen: Record<string, unknown> = {};
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    seen.auth = req.headers.authorization;
    if (req.url === '/v1/chat/completions') {
      const j = JSON.parse(body);
      seen.roles = j.messages.map((m: { role: string }) => m.role);
      seen.format = j.response_format?.type;
      const content = JSON.stringify({
        intent: 'water_issue', entities: {}, sentiment: 'neutral', urgency: 'low', confidence: 80,
        language_detected: 'bengali', verification_question: 'জল আসছে না, তাই তো?',
      });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    } else if (req.url === '/v1/audio/transcriptions') {
      seen.lang = /name="language"\r\n\r\n(\w+)/.exec(body)?.[1];
      res.end(JSON.stringify({ text: 'জল নেই' }));
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, r));
  const port = (srv.address() as { port: number }).port;
  const log = { info() {}, warn() {}, error() {} };
  const opts = { kind: 'openai-compatible' as const, baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm', timeoutMs: 2000, log };
  try {
    const a = await new OpenAICompatibleAnalyzer(opts).analyze('জল নেই', 'bn-IN');
    assert.equal(a?.intent, 'water_issue');
    assert.deepEqual(seen.roles, ['system', 'user']); // transcript never shares a message with the rules
    assert.equal(seen.format, 'json_object');
    assert.equal(seen.auth, 'Bearer k');
    const text = await new OpenAICompatibleSTT(opts).transcribe({ data: Buffer.from('x'), mimeType: 'audio/webm' }, 'bn-IN');
    assert.equal(text, 'জল নেই');
    assert.equal(seen.lang, 'bn');
    assert.equal(await new OpenAICompatibleAnalyzer({ ...opts, baseUrl: `http://127.0.0.1:${port}/nope` }).analyze('x', 'bn-IN'), null);
  } finally {
    srv.close();
  }
});

test('ws upgrade: malformed request target is rejected, server keeps running (was a crash)', async () => {
  const { createServer } = await import('node:http');
  const net = await import('node:net');
  const { attachWebSocket } = await import('./ws');
  const cfg = loadConfig({ SESSION_SECRET: SECRET });
  const srv = createServer();
  attachWebSocket(srv, cfg, {} as never, { info() {}, warn() {}, error() {} });
  await new Promise<void>((r) => srv.listen(0, r));
  const port = (srv.address() as { port: number }).port;
  const raw = (target: string) =>
    new Promise<string>((resolve) => {
      const s = net.connect(port, '127.0.0.1', () =>
        s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`),
      );
      let out = '';
      s.on('data', (d) => (out += d));
      s.on('close', () => resolve(out.split('\r\n')[0]));
      s.on('error', () => resolve(out));
    });
  try {
    assert.equal(await raw('//'), 'HTTP/1.1 400 Bad Request');
    assert.equal(await raw('/other'), 'HTTP/1.1 404 Not Found');
    assert.equal(await raw('/ws?token=forged.sig'), 'HTTP/1.1 403 Forbidden'); // no Origin header
    assert.ok(srv.listening, 'server still up');
  } finally {
    srv.close();
  }
});

// ---------- resilience (ADR-0007) ----------
test('circuit breaker: opens after 3 failures, one probe after cool-off, closes on success', async () => {
  const { CircuitBreaker } = await import('./resilience');
  let t = 0;
  const b = new CircuitBreaker('x', 3, 1000, () => t);
  b.failure(); b.failure();
  assert.equal(b.state, 'closed');
  b.failure();
  assert.equal(b.state, 'open');
  assert.equal(b.allow(), false);
  t = 1000;
  assert.equal(b.allow(), true); // the single half-open probe
  assert.equal(b.allow(), false); // nobody else while probing
  b.success();
  assert.equal(b.state, 'closed');
});

test('bulkhead: queues up to the limit, then refuses with BusyError', async () => {
  const { Bulkhead, BusyError } = await import('./resilience');
  const bh = new Bulkhead(1, 1);
  let release!: () => void;
  const first = bh.run(() => new Promise<void>((r) => (release = r)));
  const second = bh.run(async () => 'queued-ran');
  await assert.rejects(bh.run(async () => 'x'), BusyError);
  release();
  await first;
  assert.equal(await second, 'queued-ran');
});

test('resilient analyzer: primary down -> fallback answers; both down -> null (human takes the call)', async () => {
  const { ResilientAnalyzer, ResilientSTT, Bulkhead, CircuitBreaker } = await import('./resilience');
  const { PromMetrics } = await import('./metrics');
  const { mockAnalyzer } = await import('./mock');
  const log = { info() {}, warn() {}, error() {} };
  const m = new PromMetrics();
  const down = { analyze: async () => null };
  const chain = (a: typeof down | typeof mockAnalyzer, b: typeof down | typeof mockAnalyzer) => [
    { id: 'llm:primary', impl: a, breaker: new CircuitBreaker('p') },
    { id: 'llm:fallback', impl: b, breaker: new CircuitBreaker('f') },
  ];
  const r1 = new ResilientAnalyzer(chain(down, mockAnalyzer), new Bulkhead(2, 2), log, m);
  assert.equal((await r1.analyze('জল নেই', 'bn-IN'))?.intent, 'water_issue');
  const r2 = new ResilientAnalyzer(chain(down, down), new Bulkhead(2, 2), log, m);
  assert.equal(await r2.analyze('জল নেই', 'bn-IN'), null);
  assert.match(m.render(), /samvaad_provider_failures_total\{provider="llm:primary"\} 2/);

  const failing = { transcribe: async () => { throw new Error('gpu down'); } };
  const ok = { transcribe: async () => 'জল নেই' };
  const stt = new ResilientSTT(
    [{ id: 'stt:primary', impl: failing, breaker: new CircuitBreaker('s1') }, { id: 'stt:fallback', impl: ok, breaker: new CircuitBreaker('s2') }],
    new Bulkhead(2, 2), log, m,
  );
  assert.equal(await stt.transcribe({ data: Buffer.from('x'), mimeType: 'audio/webm' }, 'bn-IN'), 'জল নেই');
});

test('metrics: prometheus text format, labels escaped, gauges read at scrape time', async () => {
  const { PromMetrics } = await import('./metrics');
  const m = new PromMetrics();
  m.inc('a_total', { to: 'ESCALATED', reason: undefined });
  m.inc('a_total', { to: 'ESCALATED' });
  let n = 1;
  m.gauge('g', { x: 'q"uote' }, () => n);
  n = 5;
  const out = m.render();
  assert.match(out, /# TYPE a_total counter\na_total\{to="ESCALATED"\} 2/);
  assert.match(out, /g\{x="q_uote"\} 5/);
});

test('http: /metrics requires the bearer token when METRICS_TOKEN is set; /readyz 503 when not ready', async () => {
  const cfg = loadConfig({ DEMO_MODE: '1', METRICS_TOKEN: 'm-secret' });
  const ops = { ready: async () => { throw new Error('db down'); }, metrics: () => 'samvaad_up 1\n' };
  const log = { info() {}, warn() {}, error() {} };
  const server = createHttpApp(cfg, {} as never, log, ops).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    assert.equal((await fetch(`${base}/metrics`)).status, 401);
    assert.equal((await fetch(`${base}/metrics`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
    const ok = await fetch(`${base}/metrics`, { headers: { Authorization: 'Bearer m-secret' } });
    assert.equal(await ok.text(), 'samvaad_up 1\n');
    assert.equal((await fetch(`${base}/readyz`)).status, 503);
  } finally {
    server.close();
  }
});

test('bulkhead: a freed slot goes to the queued task, never above the limit', async () => {
  const { Bulkhead } = await import('./resilience');
  const b = new Bulkhead(1, 5);
  let peak = 0;
  const watch = <T>(p: Promise<T>) => () => ((peak = Math.max(peak, b.load.active)), p);
  let release!: () => void;
  const first = b.run(watch(new Promise<void>((r) => (release = r))));
  const queued = b.run(watch(Promise.resolve()));
  let late: Promise<void> | undefined;
  release();
  queueMicrotask(() => (late = b.run(watch(Promise.resolve())))); // lands between "slot freed" and "waiter wakes"
  await first;
  await Promise.all([queued, late]);
  assert.equal(peak, 1);
  assert.deepEqual(b.load, { active: 0, queued: 0 });
});

test('breaker: a half-open probe refused by the bulkhead does not wedge the breaker', async () => {
  const { BusyError, CircuitBreaker, ResilientAnalyzer } = await import('./resilience');
  let t = 0;
  const breaker = new CircuitBreaker('llm:primary', 1, 100, () => t);
  breaker.failure(); // open
  t = 200; // half-open
  const busy = { run: async () => { throw new BusyError('full'); }, load: { active: 0, queued: 0 } };
  const a = new ResilientAnalyzer([{ id: 'llm:primary', breaker, impl: { analyze: async () => null } }], busy as never, { info() {}, warn() {}, error() {} }, { inc() {} });
  assert.equal(await a.analyze('x', 'bn-IN'), null);
  assert.equal(breaker.allow(), true); // next request may probe
});

test('ws: every tab on a call gets the new state; a stale tab is resynced, not left behind', async () => {
  const { createServer } = await import('node:http');
  const { default: WebSocket } = await import('ws');
  const { attachWebSocket } = await import('./ws');
  const { CallService } = await import('../application/callService');
  const { mockAnalyzer, noTTS } = await import('./mock');
  const cfg = loadConfig({ DEMO_MODE: '1' });
  const repo = await SqliteCallRepository.open(':memory:');
  const log = { info() {}, warn() {}, error() {} };
  const svc = new CallService({ stt: { transcribe: async () => 'x' }, tts: noTTS, analyzer: mockAnalyzer, repo, log, metrics: { inc() {} }, language: 'bn-IN' });
  await svc.start('tabs');
  const server = createServer();
  const sockets = attachWebSocket(server, cfg, svc, log);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  type Msg = { type: string; state?: string; message?: string; speech?: unknown };
  const open = () =>
    new Promise<{ ws: InstanceType<typeof WebSocket>; next: () => Promise<Msg> }>((resolve) => {
      const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws?token=${signCallToken('tabs', cfg.sessionSecret)}`, { headers: { Origin: origin } });
      const inbox: Msg[] = [];
      const waiters: ((m: Msg) => void)[] = [];
      ws.on('message', (d) => {
        const m = JSON.parse(String(d));
        const w = waiters.shift();
        if (w) w(m);
        else inbox.push(m);
      });
      const next = () => new Promise<Msg>((r) => (inbox.length ? r(inbox.shift()!) : waiters.push(r)));
      ws.on('open', () => resolve({ ws, next }));
    });
  try {
    const a = await open();
    const b = await open();
    assert.equal((await a.next()).state, 'UNVERIFIED');
    assert.equal((await b.next()).state, 'UNVERIFIED');
    a.ws.send(JSON.stringify({ type: 'utterance', text: 'জল আসছে না' }));
    const ma = await a.next();
    const mb = await b.next();
    assert.equal(ma.state, 'VERIFYING');
    assert.equal(mb.state, 'VERIFYING'); // tab B followed along
    assert.equal(mb.speech, undefined); // but only tab A speaks
    b.ws.send(JSON.stringify({ type: 'utterance', text: 'জল আসছে না' })); // B acts on an old screen
    assert.equal((await b.next()).type, 'ERROR');
    assert.equal((await b.next()).state, 'VERIFYING'); // ...and is resynced
    a.ws.close();
    b.ws.close();
    await sockets.idle(1000);
  } finally {
    server.close();
    await repo.close();
  }
});

test('stt: a provider rejecting one bad clip does not open the breaker for everyone', async () => {
  const { CircuitBreaker, Bulkhead, ResilientSTT } = await import('./resilience');
  const { RejectedInputError } = await import('./openaiCompatible');
  const { EmptyInputError } = await import('../application/callService');
  const breaker = new CircuitBreaker('stt:primary', 2);
  const stt = new ResilientSTT(
    [{ id: 'stt:primary', breaker, impl: { transcribe: async () => { throw new RejectedInputError('HTTP 400'); } } }],
    new Bulkhead(2, 2), { info() {}, warn() {}, error() {} }, { inc() {} },
  );
  const audio = { data: Buffer.from('x'), mimeType: 'audio/webm' };
  for (let i = 0; i < 5; i++) await assert.rejects(stt.transcribe(audio, 'bn-IN'), EmptyInputError);
  assert.equal(breaker.state, 'closed');
});
