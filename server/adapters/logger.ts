// Structured JSON logs (one line per event) with PII redaction.
// Rule: never pass transcripts to the logger. redact() is the safety net if someone does.

import type { Logger } from '../application/ports';

const D = '[0-9০-৯०-९]'; // ASCII, Bengali and Devanagari digits
const NOT_D = '(?<![0-9০-৯०-९])'; // don't cut a match out of a longer number
const END = '(?![0-9০-৯०-९])';
const PATTERNS: [RegExp, string][] = [
  [new RegExp(`${NOT_D}${D}{4}[\\s-]?${D}{4}[\\s-]?${D}{4}${END}`, 'gu'), '[aadhaar]'],
  [new RegExp(`${NOT_D}(\\+?91[\\s-]?)?[6-9৬-৯६-९]${D}{9}${END}`, 'gu'), '[phone]'],
  [/[A-Z]{5}[0-9]{4}[A-Z]/g, '[pan]'],
  [/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]'],
];

export function redact(text: string): string {
  return PATTERNS.reduce((s, [re, label]) => s.replace(re, label), text);
}

function write(level: string, msg: string, fields: Record<string, unknown> = {}) {
  const line = redact(JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields }));
  (level === 'error' ? console.error : console.log)(line);
}

export const jsonLogger: Logger = {
  info: (m, f) => write('info', m, f),
  warn: (m, f) => write('warn', m, f),
  error: (m, f) => write('error', m, f),
};
