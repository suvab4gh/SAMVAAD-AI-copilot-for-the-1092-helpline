// Composition root: the ONLY file that knows which concrete adapters are used. Read this first.

import 'dotenv/config';
import { createServer } from 'node:http';
import path from 'node:path';
import express from 'express';
import { loadConfig, type Config } from './config';
import { CallService } from './application/callService';
import type { CallAnalyzer, Logger, SpeechToText, TextToSpeech } from './application/ports';
import { createHttpApp } from './adapters/http';
import { jsonLogger } from './adapters/logger';
import { mockAnalyzer, mockSTT, noTTS } from './adapters/mock';
import { OpenAICompatibleAnalyzer, OpenAICompatibleSTT, OpenAICompatibleTTS } from './adapters/openaiCompatible';
import { SqliteCallRepository } from './adapters/sqliteCallRepository';
import { attachWebSocket } from './adapters/ws';

function providers(cfg: Config, log: Logger): { stt: SpeechToText; tts: TextToSpeech; analyzer: CallAnalyzer } {
  const o = (p: Config['llm']) => ({ ...p, timeoutMs: cfg.timeoutMs, log });
  return {
    analyzer: cfg.llm.kind === 'openai-compatible' ? new OpenAICompatibleAnalyzer(o(cfg.llm)) : mockAnalyzer,
    stt: cfg.stt.kind === 'openai-compatible' ? new OpenAICompatibleSTT(o(cfg.stt)) : mockSTT,
    tts: cfg.tts.kind === 'openai-compatible' ? new OpenAICompatibleTTS({ ...o(cfg.tts), voice: cfg.tts.voice }) : noTTS,
  };
}

async function main() {
  const log = jsonLogger;
  const cfg = loadConfig();
  const repo = await SqliteCallRepository.open(cfg.dbPath);
  const calls = new CallService({ ...providers(cfg, log), repo, log, language: cfg.language });

  const app = createHttpApp(cfg, calls, log);
  const server = createServer(app);
  const wss = attachWebSocket(server, cfg, calls, log);

  if (cfg.production) {
    const dist = path.join(process.cwd(), 'dist');
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else {
    const { createServer: createVite } = await import('vite'); // dev-only dependency
    const vite = await createVite({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  }

  // Data minimisation (DPDP Act): transcripts are deleted after RETENTION_DAYS.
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
      llm: cfg.llm.kind,
      stt: cfg.stt.kind,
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
