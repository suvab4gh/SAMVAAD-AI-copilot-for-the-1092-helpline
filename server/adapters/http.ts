// Inbound HTTP adapter: security headers, health check, and "start a call" (issues a signed token).

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { CallService } from '../application/callService';
import type { Logger } from '../application/ports';
import type { Config } from '../config';
import type { StartCallResponse } from '../../shared/protocol';
import { signCallToken } from './token';

/** Same-origin by default; ALLOWED_ORIGINS for a frontend hosted elsewhere. */
export function isAllowedOrigin(origin: string | undefined, host: string | undefined, allowed: string[]): boolean {
  if (!origin) return false;
  if (allowed.length) return allowed.includes(origin);
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Fixed-window limiter per key. shortcut: in-memory, per process; use Redis when you run several servers. */
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (key: string, now = Date.now()): boolean => {
    const h = hits.get(key);
    if (!h || h.reset <= now) {
      if (hits.size > 10_000) hits.clear(); // bound memory under a flood
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    return ++h.count <= limit;
  };
}

/** Operational probes, wired in the composition root. */
export interface Ops {
  /** Throws when this instance must not receive traffic (e.g. database unusable). */
  ready(): Promise<Record<string, unknown>>;
  metrics(): string;
}

export function createHttpApp(cfg: Config, calls: CallService, log: Logger, ops: Ops): Express {
  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', 1); // only behind a reverse proxy you control, or req.ip is spoofable

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    if (cfg.production) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; connect-src 'self'; media-src 'self' data: blob:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      );
    }
    next();
  });

  // liveness: the process answers. Restart it if this fails.
  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  // readiness: dependencies usable. Take it out of the load balancer if this fails, don't restart it.
  app.get('/readyz', async (_req, res) => {
    try {
      res.json({ ok: true, ...(await ops.ready()) });
    } catch (e) {
      log.error('readyz.failed', { error: String(e) });
      res.status(503).json({ ok: false });
    }
  });

  // Prometheus scrape target. Counts only, no call data; still keep it internal (see SECURITY.md).
  const sha = (v: string) => createHash('sha256').update(v).digest(); // equal length for timingSafeEqual
  const metricsAuth = cfg.metricsToken ? sha(`Bearer ${cfg.metricsToken}`) : null;
  app.get('/metrics', (req, res) => {
    if (metricsAuth && !timingSafeEqual(sha(req.headers.authorization ?? ''), metricsAuth)) {
      res.status(401).end();
      return;
    }
    res.type('text/plain; version=0.0.4').send(ops.metrics());
  });

  const allowStart = rateLimiter(cfg.callsPerMinutePerIp, 60_000);
  app.post('/api/calls', async (req, res) => {
    if (!isAllowedOrigin(req.headers.origin, req.headers.host, cfg.allowedOrigins)) {
      res.status(403).json({ error: 'origin not allowed' });
      return;
    }
    if (!allowStart(req.ip ?? 'unknown')) {
      res.setHeader('Retry-After', '60'); // fixed 60 s window: the browser shows a countdown instead of failing
      res.status(429).json({ error: 'too many new calls from this desk, wait a minute' });
      return;
    }
    try {
      const call = await calls.start(randomUUID());
      const body: StartCallResponse = {
        callId: call.id,
        token: signCallToken(call.id, cfg.sessionSecret),
        language: cfg.language,
        demoMode: cfg.demoMode,
      };
      res.status(201).json(body);
    } catch (e) {
      log.error('http.start_call_failed', { error: String(e) });
      res.status(500).json({ error: 'could not start call' });
    }
  });

  return app;
}
