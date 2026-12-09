# ADR-0001: Ports & adapters (hexagonal) structure

**Date**: 2026-12-09
**Status**: accepted

## Context
v0.1 was one 349-line `server.ts`: HTTP, WebSocket, SQL, Gemini, Bhashini and the call rules all mixed together.
Nothing could be tested without a network, and switching AI provider meant editing the call logic.

## Decision
Split the server into three rings. Dependencies only point inward.

- `server/domain/`: pure rules (state machine, yes/no parsing, distress words, output validation). No I/O.
- `server/application/`: use cases (`CallService`) plus **ports**, the interfaces it needs (`SpeechToText`, `CallAnalyzer`, `CallRepository`…).
- `server/adapters/`: the real world (Express, `ws`, SQLite, model servers, logger). Each one implements a port.
- `server/index.ts` is the **composition root**: the only file that picks concrete adapters.

## Alternatives considered
- **Keep one file, just tidy it**: still untestable; the next provider swap repeats the pain.
- **NestJS / a DI framework**: big learning curve and lots of decorators for a ~1k-line app. Plain constructor injection does the job.
- **Microservices (separate STT/LLM services)**: the model servers already *are* separate services; our app stays one process.

## Consequences
- 👍 25 tests run in about 1 s with no network. Fakes replace ports.
- 👍 New provider = one adapter file + one line in `index.ts`.
- 👎 More files to navigate. `docs/ARCHITECTURE.md` is the map.
- ⚠️ SQLite means one server instance. When you need two, write a `PostgresCallRepository` (same port).
