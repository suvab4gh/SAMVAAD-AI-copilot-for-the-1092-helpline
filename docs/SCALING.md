# Scaling & failure modes

> Short version: **one app server handles far more calls than a helpline gets. The GPUs are the limit, and
> when they fail or fill up, the call goes to a human: it never hangs or gets lost.**

## What architecture is this?

| Layer | Pattern | Why it matters for scale |
|---|---|---|
| Code | **Hexagonal / ports & adapters** ([ADR-0001](adr/0001-ports-and-adapters.md)) | Swap SQLite → Postgres, or one model server → many, without touching call rules |
| Call rules | **Pure state machine** ([ADR-0004](adr/0004-call-safety-policy.md)) | No I/O, so it can't be slow and can't fail halfway |
| Runtime | **Modular monolith**: one Node process, event loop | No network hops between "services"; nothing to orchestrate |
| AI | **Stateless model servers behind an HTTP API** ([ADR-0002](adr/0002-open-source-openai-compatible-providers.md)) | The expensive part scales on its own, by adding GPU boxes |
| Failure handling | **Bulkhead + circuit breaker + fallback chain** ([ADR-0007](adr/0007-resilience-and-observability.md)) | One broken piece degrades to "officer handles it", not an outage |

Not microservices, on purpose: a team of 1–5 cannot run them well, and the load doesn't need them.

## Measured capacity (app only)

`npm run loadtest`, demo mode (mock AI), 4-core cloud container, Node 22, SQLite on local disk, 2026-12-09:

| Simulated callers at once | Calls | Throughput | Step latency p50 / p95 / p99 | Failures |
|---|---|---|---|---|
| 50 | 1,000 | 462 calls/s | 2.3 / 5.3 / 9.2 ms | 0 |
| 200 | 2,000 (×3 runs) | 550–613 calls/s | 2.1–2.4 / 11–50 / 23–67 ms | 0 |

A busy state helpline takes a few **calls per second** at peak. The app server has about **100×** headroom.

**What really limits you**: speech-to-text and the LLM. A Whisper or 8B LLM on one GPU serves maybe 5–20 requests
at once, and each takes 0.5–3 s. So capacity ≈ `AI_MAX_CONCURRENT` × (number of GPU servers). Measure yours with
the real models before go-live, and set `AI_MAX_CONCURRENT` to what one GPU box sustains.

## What breaks → what happens

| Failure | What the system does | What the officer sees | Detect it with |
|---|---|---|---|
| LLM server down / slow | Timeout (`PROVIDER_TIMEOUT_MS`), breaker opens after 3 failures, fallback LLM tried | Call handed over: *"AI service could not process this call"* | `samvaad_provider_circuit_open{provider="llm:primary"} 1` |
| LLM returns garbage / injected text | `parseAnalysis` rejects it, counts as a failure | Same as above | `samvaad_provider_failures_total` |
| STT server down | Breaker + fallback STT. If all fail: error message | *"speech service unavailable: try again, or handle this call manually"* | `/readyz` lists breaker states |
| Too many calls for the GPUs | Up to `AI_MAX_QUEUE` wait; after that, refused at once | *"speech service at capacity: handle this call manually"* | `samvaad_ai_queued`, `samvaad_provider_busy_total` |
| Caller says emergency words | AI skipped entirely (no dependency at all) | Red banner, *"Take over this call now"* | `samvaad_call_transitions_total{reason="distress_signal"}` |
| Browser loses connection | Reconnects 5× with backoff; call state is on the server | *"Reconnecting…"* pill, then the call resumes | – |
| App process crashes | Docker restarts it; calls are in SQLite, so they survive | Brief reconnect | container restart count |
| Database unusable | `/readyz` returns 503 → load balancer stops sending traffic | Cannot start calls (handle on the phone as before) | `/readyz` |
| Disk lost | Restore last `npm run backup` copy | – | backup job alert |

The rule behind every row: **when in doubt, hand the call to a human.** Escalation is the safe default, so every
failure path ends there.

## Scale path (when you need it, not before)

1. **More GPU servers**: put several model servers behind one URL (vLLM/Ollama behind nginx or a k8s Service).
   No code change.
2. **Second app server (high availability)**: sticky sessions on `/ws` at the load balancer; move to
   `PostgresCallRepository` (same port) and a Redis-backed rate limiter (marked `shortcut:` in `http.ts`).
3. **Many districts / states**: one deployment per state (data stays in-state), each with its own language pack.

## Day-2 operations

- **Probes**: `/healthz` = restart me if this fails; `/readyz` = stop sending me traffic if this fails.
- **Metrics**: `/metrics` (Prometheus text). Alert on the "Detect it with" column above.
- **Backups**: `npm run backup -- /backups/calls-$(date +%F).db` nightly (online, consistent: `VACUUM INTO`).
- **Updates**: Dependabot opens weekly grouped PRs; CI must pass; rebuild the image monthly for OS patches.
- **Logs**: JSON lines, PII-redacted, rotated by Docker (10 MB × 5).
