// Inbound HTTP adapter: security headers, health check, and "start a call" (issues a signed token).

import { randomUUID } from 'node:crypto';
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

export function createHttpApp(cfg: Config, calls: CallService, log: Logger): Express {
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

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  const allowStart = rateLimiter(10, 60_000);
  app.post('/api/calls', async (req, res) => {
    if (!isAllowedOrigin(req.headers.origin, req.headers.host, cfg.allowedOrigins)) {
      res.status(403).json({ error: 'origin not allowed' });
      return;
    }
    if (!allowStart(req.ip ?? 'unknown')) {
      res.status(429).json({ error: 'too many calls, slow down' });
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
