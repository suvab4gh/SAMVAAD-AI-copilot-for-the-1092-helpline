# Change log + learning journal

Every change answers **When · What · Why · Where · Learn**.
Newest first. Add an entry for every PR (copy the block at the bottom).

---

## v0.3.0: Production hardening + officer console redesign (2026-12-09)

### 13. Fail safe to a human when AI servers break or fill up
- **When**: 2026-12-09
- **What**: STT and LLM now go through a **bulkhead** (`AI_MAX_CONCURRENT`, `AI_MAX_QUEUE`), a **circuit breaker** per provider, and an optional **fallback provider** (`LLM_FALLBACK_*`, `STT_FALLBACK_*`). If everything fails, the call is escalated with the reason "AI service could not process this call".
- **Why**: Before this, a slow GPU made every call wait out its timeout, and an overloaded one got even more requests. On a helpline, the caller must never hang.
- **Where**: `server/adapters/resilience.ts`, `server/index.ts` (`providers()`), `server/config.ts`, [ADR-0007](adr/0007-resilience-and-observability.md), [SCALING.md](SCALING.md)
- **Learn**: *Release It!* (Michael Nygard): stability patterns: bulkhead, circuit breaker, fail fast.
  Two traps caught in self-review, both with tests:
  1. A freed slot must be **handed** to the next waiter. Decrementing first lets a newcomer jump the queue and go over the limit.
  2. A half-open probe that never ran must release the probe flag, or the breaker stays stuck.

### 14. Audit trail for every call
- **When**: 2026-12-09
- **What**: Schema v3 adds a `call_events` table. Each state change is written **in the same transaction** as the call row (from, to, action, reason, time). The console shows it as "Call history".
- **Why**: Auditors and officers need to know *why* a call was escalated, not just that it was.
- **Where**: `server/adapters/sqliteCallRepository.ts`, `server/application/{ports,callService}.ts`, `shared/protocol.ts`
- **Learn**: Atomic writes (`BEGIN IMMEDIATE … COMMIT`); append-only event logs.

### 15. Ops endpoints, metrics, backup, load test
- **When**: 2026-12-09
- **What**: Added `/readyz` (DB check + breaker states, returns 503 when not ready) and `/metrics` (Prometheus text format, optional `METRICS_TOKEN`). Added `npm run backup` (online `VACUUM INTO`) and `npm run loadtest`. The per-IP call rate is now configurable.
- **Why**: You can't run what you can't see. Probes let a load balancer stop sending traffic to a broken instance, and the backup is a consistent copy taken while the server is running.
- **Where**: `server/adapters/{http,metrics}.ts`, `server/backup.ts`, `scripts/loadtest.mjs`
- **Learn**: Liveness vs readiness probes; the RED method (rate, errors, duration).

### 16. Supply-chain and container hardening
- **When**: 2026-12-09
- **What**: Dependabot now opens weekly grouped update PRs for npm, GitHub Actions and the Docker base image. In Compose, the app runs read-only with `cap_drop: ALL`, `no-new-privileges`, memory and process limits, and rotated logs.
- **Why**: Security updates happen without effort, and a compromised process can do very little.
- **Where**: `.github/dependabot.yml`, `docker-compose.yml`, `SECURITY.md` (operator checklist)
- **Learn**: Principle of least privilege; Linux capabilities.

### 17. Officer console redesign
- **When**: 2026-12-09
- **What**: The dark demo screen is replaced by a light app shell:
  - A 4-step call progress rail. A step that was skipped is shown as skipped, not ticked.
  - One "what to do now" panel with the only primary button.
  - The AI's understanding, with a confidence meter that marks the 40% handover line.
  - The audit history.
  - Plain-English reasons, a "New here?" guide, and keyboard shortcuts R and N.
  - The Atkinson Hyperlegible font, self-hosted.
- **Why**: First-time officers and government IT staff could not tell what `UNVERIFIED` or `low_confidence` meant, or what to do next.
- **Where**: `src/App.tsx`, `src/icons.tsx`, `src/index.css`, `src/useCall.ts`, [ADR-0008](adr/0008-officer-console-design-system.md)
- **Learn**: WCAG 2.2 AA; "Don't make me think" (Steve Krug); progressive disclosure.

### Verified on 2026-12-09
- `npm run check`: types ✅, 32/32 tests ✅, build ✅.
- Load test, mock AI, 4-core container: 200 callers at once, 2,000 calls, 3 runs, **0 failures**, p95 11–50 ms per step (see SCALING.md).
- `/readyz` and `/metrics` checked live. The counters match the load test (3,000 calls).
- Browser (Chromium, 1440 px and 375 px):
  - Tested the water call (no, then yes), the fire escalation and the N shortcut.
  - No console errors, and no horizontal scroll on mobile.
- **Not verified**:
  - Docker / Compose hardening, because there is no Docker daemon here.
  - Real GPU model servers under load.
  - A screen reader pass.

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
