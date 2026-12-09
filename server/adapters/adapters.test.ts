import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signCallToken, verifyCallToken } from './token';
import { redact } from './logger';
import { isAllowedOrigin, rateLimiter } from './http';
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
  await repo.save({ id: 'a', state: 'UNVERIFIED', failures: 0, transcript: '', analysis: null });
  await repo.save({ id: 'a', state: 'VERIFYING', failures: 1, transcript: 'জল', analysis: null });
  assert.deepEqual(await repo.load('a'), { id: 'a', state: 'VERIFYING', failures: 1, transcript: 'জল', analysis: null });
  assert.equal(await repo.load('missing'), null);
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
