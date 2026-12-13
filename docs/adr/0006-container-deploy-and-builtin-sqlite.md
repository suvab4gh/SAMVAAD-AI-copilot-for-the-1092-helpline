# ADR-0006: Deploy as a container; built-in `node:sqlite`

**Date**: 2026-12-09
**Status**: accepted

## Context
- `vercel.json` deployed only the static frontend. Vercel functions can't hold WebSockets or a SQLite file, so the deployed app could never connect.
- The `sqlite3` npm package compiled native code and pulled in a `tar` version with a high-severity advisory (GHSA-p96f-8xj2-g85p) that its own range couldn't fix.
- `npm audit` also flagged express's `proxy-addr` (critical, IP spoofing) and `body-parser` (high).

## Decision
- Ship one **Docker image** (multi-stage, production deps only, non-root, healthcheck, `/app/data` volume). Run it on any VM or container host: an Indian region of a MeitY-empanelled cloud for government use. Delete `vercel.json`.
- `docker-compose.yml` adds **Ollama** for a fully local, open-source stack.
- Use Node's built-in **`node:sqlite`** (Node ≥ 22.13). This removes `sqlite`, `sqlite3`, `@types/sqlite3` and the native build.
- Update express to 4.22.3. The production audit is now clean at high severity, and CI enforces it.

## Alternatives considered
- **Keep Vercel + a managed realtime service**: more vendors, and data leaves our control.
- **better-sqlite3**: excellent, but still a native module. The built-in driver needs nothing.

## Consequences
- 👍 Fewer dependencies (54 packages removed), no compiler needed, and the image is smaller.
- 👎 `node:sqlite` still prints an "experimental" warning on Node 22. The API is small and covered by tests.
- ⚠️ One instance only (SQLite file). See ADR-0001 for the Postgres path.
