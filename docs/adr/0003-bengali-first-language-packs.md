# ADR-0003: Bengali first, regions as language packs

**Date**: 2026-12-09
**Status**: accepted

## Context
v0.1 hardcoded Kannada (`"kn"`) in the STT call, prompt, yes-words and UI. The maintainer is from Bengal and wants a
**regional** product: start with West Bengal, then add other states without rewriting.

## Decision
- `DEFAULT_LANGUAGE=bn-IN` by default.
- Everything language-specific lives in **one file**, `server/domain/languages.ts`, as a `LanguagePack`: yes/no words, distress words, and the spoken replies (ask again / confirmed / escalated).
- Packs today: Bengali, Hindi, English. **Yes/no and distress checks look at all packs at once**, because Bengal callers code-mix (e.g. "হ্যাঁ, ok", "thik ache").
- All text is NFC-normalised before comparison. Bengali has two encodings for য় (one code point, or য + nukta), and both must match.

## Alternatives considered
- **i18n library (i18next)**: built for UI strings, not domain word lists. Overkill for three short messages per language.
- **Let the LLM decide yes/no**: slower, costs a model call, and can be talked into things. Word lists are predictable and testable.

## Consequences
- 👍 New region = add one pack + pick it in `.env`.
- 👎 Word lists need native-speaker review. Dialects (Sylheti, Chittagonian…) are not covered yet.
- ⚠️ Distress words are matched as token *prefixes* (আগুন also matches আগুনে). False alarms just mean a human takes the call: the safe direction.
