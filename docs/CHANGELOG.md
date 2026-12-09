# Change log + learning journal

Every change answers **When · What · Why · Where · Learn**.
Newest first. Add an entry for every PR (copy the block at the bottom).

---

## v0.2.0: Architecture revamp: Bengali-first, open-source, secure (2026-12-09)

### 1. Ports & adapters structure
- **When**: 2026-12-09
- **What**: Replaced the 349-line `server.ts` with `server/domain`, `server/application`, `server/adapters` and a composition root `server/index.ts`.
- **Why**: Nothing could be tested or swapped. Call rules, SQL and HTTP were tangled.
- **Where**: `server/**`, [ADR-0001](adr/0001-ports-and-adapters.md)
- **Learn**: "Hexagonal architecture" / "ports and adapters" (Alistair Cockburn). Key idea: *dependencies point inward*.

### 2. Fixed the call state machine
- **When**: 2026-12-09
- **What**: Pure `transition()` function with an explicit rule table. High urgency now **verifies** instead of escalating. "No" asks again, and a second "no" escalates. Events in the wrong state are rejected.
- **Why**: The old rules escalated the prompt's own water example, got stuck after "no", and allowed "yes" without a read-back.
- **Where**: `server/domain/callStateMachine.ts`, [ADR-0004](adr/0004-call-safety-policy.md)
- **Learn**: Finite state machines; "make illegal states unrepresentable".

### 3. Bengali-first language packs
- **When**: 2026-12-09
- **What**: `DEFAULT_LANGUAGE=bn-IN`. Bengali, Hindi and English packs (yes/no, distress words, spoken replies). The prompt has Bengali examples (Behala water, house fire). Text is NFC-normalised and matched on word boundaries.
- **Why**: Kannada was hardcoded, and the product is now regional, starting with Bengal. `includes()` read "no, not correct" as yes.
- **Where**: `server/domain/languages.ts`, `server/domain/text.ts`, `server/application/prompt.ts`, [ADR-0003](adr/0003-bengali-first-language-packs.md)
- **Learn**: Unicode normalisation (NFC vs NFD), code-mixing in Indian speech.

### 4. Open-source AI providers instead of Gemini/Bhashini SDK calls
- **When**: 2026-12-09
- **What**: One adapter family speaking the OpenAI-compatible API, which works with Ollama, vLLM (Sarvam-M, Llama, Gemma) and Whisper servers. `mock` providers for offline demos. Removed `@google/genai`.
- **Why**: Data must stay in India (DPDP Act), there should be no vendor lock-in, and anyone can run it free. `gemini-1.5-flash` was retired.
- **Where**: `server/adapters/openaiCompatible.ts`, `server/adapters/mock.ts`, `.env.example`, [ADR-0002](adr/0002-open-source-openai-compatible-providers.md)
- **Learn**: De-facto standard APIs; adapter contract tests (`adapters.test.ts` runs a fake server).

### 5. Security hardening
- **When**: 2026-12-09
- **What**:
  - Server-generated call IDs with signed 2-hour tokens.
  - Origin check, rate limits, message size limits and an audio type allowlist.
  - Unknown WebSocket paths closed.
  - Security headers and CSP.
  - Demo/text input only in `DEMO_MODE`.
  - Production refuses to start with mocks or without `SESSION_SECRET`.
  - Removed the dead `define` in `vite.config.ts` that could have leaked the API key into the browser.
- **Why**: Anyone could connect, hijack `call-1234`, and burn paid API credit. Demo backdoors worked in production.
- **Where**: `server/adapters/token.ts`, `http.ts`, `ws.ts`, `server/config.ts`, [ADR-0005](adr/0005-call-tokens-and-origin-check.md)
- **Learn**: OWASP Top 10 (A01 Broken Access Control, A04 Insecure Design), HMAC, timing-safe comparison.

### 6. LLM output treated as untrusted
- **When**: 2026-12-09
- **What**:
  - `parseAnalysis()` validates enums, range-checks confidence (0–100) and limits string length.
  - The transcript is sent as the *user* message and the rules as the *system* message.
  - A distress keyword check runs **before** and **without** the LLM.
- **Why**: Callers could prompt-inject "urgency low", and invalid JSON used to silently escalate or crash.
- **Where**: `server/domain/analysis.ts`, `server/application/prompt.ts`, `server/domain/text.ts`
- **Learn**: OWASP LLM Top 10: LLM01 Prompt Injection, LLM05 Improper Output Handling.

### 7. Privacy: PII-redacted logs + retention
- **When**: 2026-12-09
- **What**:
  - JSON logs never include transcripts. `redact()` masks phone, Aadhaar (ASCII/Bengali/Devanagari digits), PAN and email.
  - Calls are deleted after `RETENTION_DAYS` (30).
  - The data folder is owner-only (0700) and git-ignored.
  - The browser no longer `console.log`s transcripts.
- **Why**: Distress calls hold addresses and children's names. The old app kept them in plain text forever.
- **Where**: `server/adapters/logger.ts`, `server/index.ts`, `.gitignore`
- **Learn**: DPDP Act 2023 principles: purpose limitation, data minimisation, storage limitation.

### 8. Reliability
- **When**: 2026-12-09
- **What**:
  - Every message is answered with `STATE` or `ERROR`, so the UI never hangs on PROCESSING.
  - Per-call serialisation, provider timeouts, WebSocket heartbeat.
  - Reconnect with backoff that resumes from the DB.
  - Graceful SIGTERM shutdown, `/healthz`.
  - The browser records **one** complete audio file (chunked webm was undecodable) and picks a supported MIME type (Safari).
- **Why**: The old version hung on errors, lost state on reconnect, and real STT could never work.
- **Where**: `server/adapters/ws.ts`, `server/application/callService.ts`, `src/useCall.ts`
- **Learn**: Idempotency, backpressure, "always reply" protocols.

### 9. Built-in SQLite + versioned migrations
- **When**: 2026-12-09
- **What**:
  - Switched to Node's `node:sqlite`, with WAL mode and a busy timeout.
  - Migrations are versioned with `PRAGMA user_version`. Existing `calls.db` files upgrade in place: v1→v2 adds `failures`, `updated_at` and an index.
  - The DB path comes from `DB_PATH`.
- **Why**: The `sqlite3` package compiled native code and pulled in vulnerable `tar`. There was no migration story.
- **Where**: `server/adapters/sqliteCallRepository.ts`, [ADR-0006](adr/0006-container-deploy-and-builtin-sqlite.md)
- **Learn**: Schema migrations, WAL journaling.

### 10. Dependencies & build
- **When**: 2026-12-09
- **What**:
  - Package renamed to `samvaad` (was `react-example`).
  - Removed: `@google/genai`, `motion`, `lucide-react`, `autoprefixer`, `sqlite`, `sqlite3`.
  - Build tools moved to devDependencies. Added `@types/react`.
  - Updated express to 4.22.3, which fixes critical `proxy-addr` and high `body-parser` advisories.
  - `strict` TypeScript turned on. Vite is now dev-only and dynamically imported.
- **Why**: Smaller attack surface, honest types, and the production image ships no build tools.
- **Where**: `package.json`, `tsconfig.json`, `vite.config.ts`
- **Learn**: `npm audit`, devDependencies vs dependencies, TypeScript strict mode.

### 11. Tests, CI, Docker, open-source files
- **When**: 2026-12-09
- **What**:
  - 21 tests at first, 25 after the review round (Node's built-in `node:test`, no new library): domain, use cases, adapters, and a contract test against a fake OpenAI-compatible server.
  - GitHub Actions CI: types, tests, build, audit.
  - Multi-stage non-root `Dockerfile`, and `docker-compose.yml` with Ollama.
  - Removed `vercel.json`.
  - Added `LICENSE` (Apache-2.0), `CONTRIBUTING.md`, `SECURITY.md`, ADRs, this log, `ROADMAP.md`.
- **Why**: Vercel couldn't run WebSockets. There were zero tests. The project should be open source and safe to contribute to.
- **Where**: `server/**/*.test.ts`, `.github/workflows/ci.yml`, `Dockerfile`, `docker-compose.yml`, root `*.md`
- **Learn**: Test pyramid, CI gates, container best practices (multi-stage, non-root, healthcheck).

### 12. Review round: 7 bugs found by an independent reviewer, all fixed
- **When**: 2026-12-09
- **What**:
  1. A request to `GET //` with an Upgrade header **crashed the server** (uncaught `new URL` throw). Now it gets a 400 and there is a socket error handler.
  2. A distress word inside a yes/no answer now escalates (it used to count as "unclear").
  3. Bengali negatives `নেই / নাই / হয়নি / -িনি` (ঠিক বুঝিনি) are now NO. Before, "ঠিক হয়নি" could **confirm a wrong read-back**.
  4. Distress spelling variants added (বাচাও, ডুব*, আগুণ). `आग` and `fire` now match only as whole words (not आगे or fired).
  5. The browser releases the mic on new call or unmount, ignores double clicks, and recovers if reading the recording fails.
  6. The WebSocket rate limit is per call, so reconnecting no longer resets it.
  7. The proxy setup (`TRUST_PROXY`, `ALLOWED_ORIGINS`) is documented.
- **Why**: "Reiterate until it's right". A second pair of eyes found real safety bugs that the first set of tests missed.
- **Where**: `server/adapters/ws.ts`, `server/domain/{languages,text,callStateMachine}.ts`, `server/application/callService.ts`, `src/useCall.ts`, `.env.example`, `SECURITY.md`
- **Learn**: Regression tests: each bug got a test that would have caught it (25 tests now). Negation in Bengali is often a **suffix** (-নি), not a separate word.

### Verified on 2026-12-09
- `npm run check`: types ✅, 25/25 tests ✅, build ✅.
- Live server: bad origin gets 403, forged token gets 401. Water call reaches CONFIRMED. Fire call reaches ESCALATED (distress). No twice reaches ESCALATED. Bad messages get clear errors.
- An old v0.1 `calls.db` migrated to schema v2 with its rows intact.
- Production refuses to start without `SESSION_SECRET`, and sends CSP / X-Frame-Options headers.
- Browser (Chromium): demo flow works end to end, Bengali renders, and there are no console errors.
- **Not verified**: Docker image build (no Docker daemon here). Real Whisper/Ollama/Sarvam servers. Real microphone audio.

---

## Template for the next entry

```md
### N. <short title>
- **When**: YYYY-MM-DD
- **What**: what changed, in one or two lines
- **Why**: the problem it solves
- **Where**: files, ADR link
- **Learn**: concept or link worth studying
```

## v0.1.0: Prototype (before 2026-12-09)
Single-file Express + WebSocket server, Gemini for intent, Bhashini for STT/TTS (mocked), Kannada-only, React demo UI.
