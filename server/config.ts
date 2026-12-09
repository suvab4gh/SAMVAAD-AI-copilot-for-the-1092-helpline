// All environment parsing lives here. The app fails at startup, not mid-call, when config is wrong.

import { randomBytes } from 'node:crypto';
import { isLanguageCode, type LanguageCode } from './domain/languages';

export interface ProviderConfig {
  kind: 'mock' | 'openai-compatible' | 'none';
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface Config {
  production: boolean;
  port: number;
  host: string;
  trustProxy: boolean;
  dbPath: string;
  retentionDays: number;
  language: LanguageCode;
  sessionSecret: string;
  allowedOrigins: string[]; // empty = same origin only
  demoMode: boolean; // typed text input + mock providers
  timeoutMs: number;
  llm: ProviderConfig;
  stt: ProviderConfig;
  tts: ProviderConfig & { voice: string };
}

function provider(env: NodeJS.ProcessEnv, prefix: string, fallbackKind: ProviderConfig['kind']): ProviderConfig {
  const kind = (env[`${prefix}_PROVIDER`] || fallbackKind) as ProviderConfig['kind'];
  if (!['mock', 'openai-compatible', 'none'].includes(kind)) throw new Error(`${prefix}_PROVIDER must be mock | openai-compatible | none`);
  const cfg = {
    kind,
    baseUrl: (env[`${prefix}_BASE_URL`] || '').replace(/\/+$/, ''),
    apiKey: env[`${prefix}_API_KEY`] || '',
    model: env[`${prefix}_MODEL`] || '',
  };
  if (kind === 'openai-compatible' && (!cfg.baseUrl || !cfg.model)) {
    throw new Error(`${prefix}_BASE_URL and ${prefix}_MODEL are required when ${prefix}_PROVIDER=openai-compatible`);
  }
  return cfg;
}

const int = (v: string | undefined, d: number) => (v && /^\d+$/.test(v) ? Number(v) : d);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const demoMode = (env.DEMO_MODE ?? (production ? '0' : '1')) === '1';

  const language = env.DEFAULT_LANGUAGE || 'bn-IN';
  if (!isLanguageCode(language)) throw new Error(`DEFAULT_LANGUAGE ${language} has no language pack (server/domain/languages.ts)`);

  let sessionSecret = env.SESSION_SECRET || '';
  if (sessionSecret.length < 32) {
    if (production) throw new Error('SESSION_SECRET (32+ chars) is required in production');
    sessionSecret = randomBytes(32).toString('hex'); // dev only: tokens die on restart, which is fine
  }

  const cfg: Config = {
    production,
    port: int(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    trustProxy: env.TRUST_PROXY === '1',
    dbPath: env.DB_PATH || './data/calls.db',
    retentionDays: int(env.RETENTION_DAYS, 30),
    language,
    sessionSecret,
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    demoMode,
    timeoutMs: int(env.PROVIDER_TIMEOUT_MS, 20000),
    llm: provider(env, 'LLM', 'mock'),
    stt: provider(env, 'STT', 'mock'),
    tts: { ...provider(env, 'TTS', 'none'), voice: env.TTS_VOICE || '' },
  };

  const fake = [cfg.llm, cfg.stt].some((p) => p.kind !== 'openai-compatible');
  if (fake && !demoMode) throw new Error('LLM/STT are mock: configure real providers, or set DEMO_MODE=1 for a demo');
  return cfg;
}
