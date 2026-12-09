// Composition root: the ONLY file that knows which concrete adapters are used. Read this first.

import 'dotenv/config';
import { createServer } from 'node:http';
import path from 'node:path';
import express from 'express';
import { loadConfig, type Config, type ProviderConfig } from './config';
import { CallService } from './application/callService';
import type { CallAnalyzer, Logger, Metrics, SpeechToText, TextToSpeech } from './application/ports';
import { createHttpApp } from './adapters/http';
import { jsonLogger } from './adapters/logger';
import { PromMetrics } from './adapters/metrics';
import { mockAnalyzer, mockSTT, noTTS } from './adapters/mock';
import { OpenAICompatibleAnalyzer, OpenAICompatibleSTT, OpenAICompatibleTTS } from './adapters/openaiCompatible';
import { Bulkhead, CircuitBreaker, ResilientAnalyzer, ResilientSTT, type Provider } from './adapters/resilience';
import { SqliteCallRepository } from './adapters/sqliteCallRepository';
import { attachWebSocket } from './adapters/ws';

/** primary -> optional fallback, each behind its own circuit breaker; one bulkhead per port. */
function providers(cfg: Config, log: Logger, metrics: PromMetrics) {
  const o = (p: ProviderConfig) => ({ ...p, timeoutMs: cfg.timeoutMs, log });
  const chain = <T>(port: string, make: (p: ProviderConfig) => T, mock: T, configs: ProviderConfig[]): Provider<T>[] =>
    configs
      .filter((p) => p.kind !== 'none')
      .map((p, i) => {
        const id = `${port}:${i === 0 ? 'primary' : 'fallback'}`;
        const breaker = new CircuitBreaker(id);
        metrics.gauge('samvaad_provider_circuit_open', { provider: id }, () => (breaker.state === 'open' ? 1 : 0));
        return { id, breaker, impl: p.kind === 'openai-compatible' ? make(p) : mock };
      });

  const llmBulkhead = new Bulkhead(cfg.aiMaxConcurrent, cfg.aiMaxQueue);
  const sttBulkhead = new Bulkhead(cfg.aiMaxConcurrent, cfg.aiMaxQueue);
  metrics.gauge('samvaad_ai_inflight', { port: 'llm' }, () => llmBulkhead.load.active);
  metrics.gauge('samvaad_ai_queued', { port: 'llm' }, () => llmBulkhead.load.queued);
  metrics.gauge('samvaad_ai_inflight', { port: 'stt' }, () => sttBulkhead.load.active);
  metrics.gauge('samvaad_ai_queued', { port: 'stt' }, () => sttBulkhead.load.queued);

  const llmChain = chain<CallAnalyzer>('llm', (p) => new OpenAICompatibleAnalyzer(o(p)), mockAnalyzer, [cfg.llm, cfg.llmFallback]);
  const sttChain = chain<SpeechToText>('stt', (p) => new OpenAICompatibleSTT(o(p)), mockSTT, [cfg.stt, cfg.sttFallback]);
  const tts: TextToSpeech = cfg.tts.kind === 'openai-compatible' ? new OpenAICompatibleTTS({ ...o(cfg.tts), voice: cfg.tts.voice }) : noTTS;

  return {
    analyzer: new ResilientAnalyzer(llmChain, llmBulkhead, log, metrics),
    stt: new ResilientSTT(sttChain, sttBulkhead, log, metrics),
    tts,
    breakers: [...llmChain, ...sttChain].map((p) => p.breaker),
  };
}

async function main() {
  const log = jsonLogger;
  const cfg = loadConfig();
  const metrics = new PromMetrics();
  const repo = await SqliteCallRepository.open(cfg.dbPath);
  const { breakers, ...ai } = providers(cfg, log, metrics);
  const calls = new CallService({ ...ai, repo, log, metrics: metrics as Metrics, language: cfg.language });

  const app = createHttpApp(cfg, calls, log, {
    ready: async () => {
      await repo.ping();
      // AI outages don't make us unready: calls still reach humans. Report them for dashboards.
      return { providers: Object.fromEntries(breakers.map((b) => [b.name, b.state])) };
    },
    metrics: () => metrics.render(),
  });
  const server = createServer(app);
  const wss = attachWebSocket(server, cfg, calls, log);
  metrics.gauge('samvaad_ws_connections', {}, () => wss.clients.size);

  if (cfg.production) {
    const dist = path.join(process.cwd(), 'dist');
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else {
    const { createServer: createVite } = await import('vite'); // dev-only dependency
    const vite = await createVite({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  }

  // Data minimisation (DPDP Act): transcripts and their audit trail are deleted after RETENTION_DAYS.
  const purge = () =>
    repo.purgeOlderThan(cfg.retentionDays).then(
      (n) => n && log.info('retention.purged', { calls: n }),
      (e) => log.error('retention.failed', { error: String(e) }),
    );
  void purge();
  setInterval(purge, 60 * 60 * 1000).unref();

  server.listen(cfg.port, cfg.host, () =>
    log.info('server.started', {
      url: `http://localhost:${cfg.port}`,
      language: cfg.language,
      demoMode: cfg.demoMode,
      llm: [cfg.llm.kind, cfg.llmFallback.kind],
      stt: [cfg.stt.kind, cfg.sttFallback.kind],
      tts: cfg.tts.kind,
    }),
  );

  const shutdown = (signal: string) => {
    log.info('server.stopping', { signal });
    wss.clients.forEach((c) => c.close(1001, 'server restarting'));
    server.close(() => repo.close().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((e) => {
  jsonLogger.error('server.failed_to_start', { error: String(e) });
  process.exit(1);
});
