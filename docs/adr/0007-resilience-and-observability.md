# ADR-0007: Fail safe to a human: bulkhead, circuit breaker, fallback, audit trail

**Date**: 2026-12-09
**Status**: accepted

## Context
Every call depends on two GPU model servers (STT, LLM). If one is slow, every call waits on its timeout; if it's
overloaded, more requests make it worse; if it's down, nothing says so. A helpline cannot hang a caller in any of
these cases. We also had no record of *why* a call ended the way it did, which audits need.

## Decision
- **Bulkhead** per model port (`AI_MAX_CONCURRENT`, `AI_MAX_QUEUE`): past the queue, work is refused at once.
- **Circuit breaker** per provider (3 failures → skip for 30 s → one probe request).
- **Fallback chain**: primary, then optional `*_FALLBACK_*` provider. All exhausted = `null` analysis, which the
  state machine already escalates to a human.
- **Audit trail**: each state change is stored with an event row in the same transaction (`call_events`).
- **Probes and metrics**: `/healthz`, `/readyz`, `/metrics` in Prometheus text format, written by hand (about 50 lines).

## Alternatives considered
- **opossum / cockatiel libraries**: good, but about 100 lines of our own code covers our two ports and is
  easier to read and test.
- **prom-client**: the standard, but it pulls in a dependency tree for 8 metrics. Switch if we need histograms.
- **Retries with backoff**: they make an overloaded GPU worse, and the caller is waiting live. A fallback to a
  *different* server is better than retrying the same one.
- **Queue + workers (BullMQ, Redis)**: right for batch jobs, wrong for a live call that needs an answer now.

## Consequences
- 👍 No single model failure can block calls; every failure is visible in metrics and has a plain-English reason in the UI.
- 👍 Audit history is a SQL query away, and never out of step with the call row.
- 👎 Breaker state is per process: two app servers learn about a dead GPU separately (fine at this scale).
- ⚠️ A bad `AI_MAX_CONCURRENT` can under-use GPUs or overload them: measure with real models, watch `samvaad_ai_queued`.
