// The LLM's answer is untrusted input: parse it into this shape or reject it.

export const URGENCIES = ['low', 'medium', 'high'] as const;
export const SENTIMENTS = ['neutral', 'frustrated', 'angry', 'distressed'] as const;
export type Urgency = (typeof URGENCIES)[number];
export type Sentiment = (typeof SENTIMENTS)[number];

export interface Analysis {
  intent: string;
  entities: { location: string | null; issue_type: string | null; duration: string | null };
  sentiment: Sentiment;
  urgency: Urgency;
  confidence: number; // 0-100
  language_detected: string;
  verification_question: string;
}

const MAX_LEN = 300;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, MAX_LEN) : null);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | null =>
  allowed.includes(v as T) ? (v as T) : null;

/** Accepts the raw model text (may contain ``` fences or chatter) and returns a valid Analysis or null. */
export function parseAnalysis(raw: string): Analysis | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;

  const sentiment = oneOf(o.sentiment, SENTIMENTS);
  const urgency = oneOf(o.urgency, URGENCIES);
  const confidence = typeof o.confidence === 'number' && Number.isFinite(o.confidence) ? o.confidence : null;
  const question = str(o.verification_question);
  const intent = str(o.intent);
  if (!sentiment || !urgency || confidence === null || !question || !intent) return null;

  const e = (o.entities && typeof o.entities === 'object' ? o.entities : {}) as Record<string, unknown>;
  return {
    intent,
    entities: { location: str(e.location), issue_type: str(e.issue_type), duration: str(e.duration) },
    sentiment,
    urgency,
    confidence: Math.min(100, Math.max(0, Math.round(confidence))),
    language_detected: str(o.language_detected) ?? 'unknown',
    verification_question: question,
  };
}
