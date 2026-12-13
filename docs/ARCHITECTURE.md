# Architecture

> Short version: **pure rules in the middle, plug-in adapters at the edges.** Read `server/index.ts` first.

## The picture

```mermaid
flowchart LR
  Browser["Officer console (React)\nsrc/App.tsx + src/useCall.ts"]
  subgraph Server["Node server"]
    HTTP["HTTP adapter\nPOST /api/calls\n/healthz /readyz /metrics"]
    WS["WebSocket adapter\n/ws?token=…"]
    SVC["CallService\n(use cases)"]
    DOM["Domain\nstate machine · yes/no · distress · validation"]
    Ports{{"Ports\nSTT · LLM · TTS · Repo · Metrics"}}
    RES["Resilience\nbulkhead · breaker · fallback"]
  end
  STT["Whisper server\n(Speaches, LocalAI…)"]
  LLM["LLM server\n(Ollama / vLLM: Sarvam-M, Llama…)"]
  TTS["TTS server (optional)"]
  DB[("SQLite\nnode:sqlite")]

  Browser -- "1 start call" --> HTTP
  Browser -- "2 audio / reply" --> WS
  HTTP --> SVC
  WS --> SVC
  SVC --> DOM
  SVC --> Ports
  Ports --> RES --> STT & LLM
  Ports --> TTS & DB
```

Dependencies only point **inward**: adapters → application → domain. The domain imports nothing from outside.

## Folder map

| Folder | What lives here | Rule |
|---|---|---|
| `server/domain/` | `callStateMachine.ts`, `text.ts` (yes/no, distress), `analysis.ts` (LLM output validation), `languages.ts` | No I/O, no frameworks. 100% unit-testable |
| `server/application/` | `callService.ts` (use cases), `ports.ts` (interfaces), `prompt.ts` | Talks to the world **only** through ports |
| `server/adapters/` | `http.ts`, `ws.ts`, `openaiCompatible.ts`, `mock.ts`, `sqliteCallRepository.ts`, `token.ts`, `logger.ts`, `resilience.ts`, `metrics.ts` | Each implements a port or is an entry point |
| `server/config.ts` | Reads `.env`, fails fast on bad config | The only place reading `process.env` |
| `server/index.ts` | Composition root: wires adapters into the service | The only place choosing concrete classes |
| `shared/protocol.ts` | Message types used by **both** server and browser | Change it → both sides type-check |
| `src/` | React console: `useCall.ts` (logic) + `App.tsx` (view) + `icons.tsx` | View has no network code |
| `scripts/loadtest.mjs`, `server/backup.ts` | Ops tools: load test, online backup | Not loaded by the server |

## One call, step by step

1. The browser calls `POST /api/calls`. The server creates a call (UUID), saves it, and returns a **signed token**.
2. The browser opens `/ws?token=…`. The server checks the token and Origin, then sends the current state (so reconnects resume).
3. The officer records the caller, and the browser sends **one** complete audio file (`utterance`).
4. `CallService.handleUtterance`:
   1. STT turns the audio into text.
   2. `hasDistressSignal()` checks for distress. If found, the call is **ESCALATED** and the LLM is skipped.
   3. Otherwise the LLM produces JSON, and `parseAnalysis()` validates it. Invalid JSON escalates.
   4. `transition()` decides the next state, and the repository saves it.
   5. The read-back question is spoken (TTS audio, or the browser voice).
5. The caller answers. The browser sends a `reply`, `classifyReply()` reads yes/no, and the call becomes **CONFIRMED**, gets asked again, or is **ESCALATED**.

Per-call operations are **serialised** (`CallService.serialized`), so two messages can't race.

Every state change is saved **together with an audit event** (`call_events` table, one SQLite transaction), and the
console shows that history. If the call row is saved, its history is too.

## When something breaks

STT and LLM calls go through `adapters/resilience.ts`: a **bulkhead** caps requests per model server, a **circuit
breaker** per provider skips a dead one for 30 s, and an optional **fallback** provider is tried next. If every option
fails, the analyzer returns `null`, and the state machine already turns that into *escalate to a human*. Full table:
[SCALING.md](SCALING.md), decision: [ADR-0007](adr/0007-resilience-and-observability.md).

## How to…

| Task | Do this |
|---|---|
| Add a language / state | Add a pack in `server/domain/languages.ts`, set `DEFAULT_LANGUAGE`, add test cases in `domain.test.ts` |
| Use a different model | Change `LLM_BASE_URL` / `LLM_MODEL` in `.env`. No code |
| Add a provider with a non-OpenAI API (e.g. Bhashini) | New class implementing the port in `server/adapters/`, one line in `index.ts`, a contract test |
| Move to Postgres | New `PostgresCallRepository implements CallRepository` |
| Change a safety rule | Edit `callStateMachine.ts` + its test, and update ADR-0004 |

## Where the safety and security pieces are

| Concern | Where |
|---|---|
| Who may open a call socket | `adapters/token.ts`, `adapters/ws.ts` (upgrade handler) |
| Abuse limits | `adapters/http.ts` `rateLimiter`, `ws.ts` `maxPayload` + per-socket limit |
| Untrusted input | `ws.ts` `parseClientMessage`, `analysis.ts` `parseAnalysis` |
| Prompt injection | `application/prompt.ts` (system vs user role) + `text.ts` (LLM-free distress check) |
| PII in logs | `adapters/logger.ts` `redact()`; transcripts are never logged |
| Data retention | `RETENTION_DAYS`, purge job in `index.ts` |
| Browser hardening | security headers + CSP in `http.ts` |
| Audit trail | `call_events` table, `sqliteCallRepository.ts`; shown in the console |
| Health / metrics | `/healthz` (alive), `/readyz` (DB + breakers), `/metrics` (Prometheus, optional `METRICS_TOKEN`) |
| Container hardening | `docker-compose.yml`: read-only root, `cap_drop: ALL`, no-new-privileges |

Decisions and trade-offs are recorded in [docs/adr/](adr/README.md).
