import { LANGUAGES } from './languages';

// Callers code-mix (Bengali + Hindi + English), so every check looks at all packs.
const ALL = Object.values(LANGUAGES);
const norm = (s: string) => s.normalize('NFC').toLowerCase();
const set = (words: string[]) => new Set(words.map(norm));

const YES = set(ALL.flatMap((l) => l.yes));
const NO = set(ALL.flatMap((l) => l.no));
const NEG_SUFFIXES = ALL.flatMap((l) => l.negativeSuffixes ?? []).map(norm);
const DISTRESS = ALL.flatMap((l) => l.distress).map(norm);
const DISTRESS_EXACT = set(ALL.flatMap((l) => l.distressExact ?? []));

const isNegative = (w: string) => NO.has(w) || NEG_SUFFIXES.some((s) => w.endsWith(s));

export function tokens(text: string): string[] {
  return norm(text).split(/[\s\p{P}\p{S}]+/u).filter(Boolean);
}

export type ReplyKind = 'yes' | 'no' | 'unclear';

/** "না, ঠিক না", "ঠিক বুঝিনি" and "no, not correct" must be NO, so negatives win over positives. */
export function classifyReply(text: string): ReplyKind {
  const t = tokens(text);
  if (t.some(isNegative)) return 'no';
  if (t.some((w) => YES.has(w))) return 'yes';
  return 'unclear';
}

/**
 * Deterministic safety net that does not depend on the LLM (a caller cannot talk it out of escalating).
 * Single words match as token prefixes so inflections count (আগুন -> আগুনে); phrases match as substrings.
 * False positives only mean a human takes the call, which is the safe failure.
 */
export function hasDistressSignal(text: string): boolean {
  const n = norm(text);
  const t = tokens(text);
  if (t.some((w) => DISTRESS_EXACT.has(w))) return true;
  return DISTRESS.some((kw) => (kw.includes(' ') ? n.includes(kw) : t.some((w) => w.startsWith(kw))));
}
