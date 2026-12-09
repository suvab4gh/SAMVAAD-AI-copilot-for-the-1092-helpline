# ADR-0005: Signed call tokens + origin check (interim auth)

**Date**: 2026-12-09
**Status**: accepted (to be superseded by officer login)

## Context
v0.1 let anyone open `/ws/<any-id>`:
- Call IDs were `call-<0..9999>`, so another browser could hijack a live call, or delete it by disconnecting.
- Every message triggered paid AI calls, with no limits.

## Decision
- `POST /api/calls` creates the call. The **server** picks the ID (`crypto.randomUUID()`) and returns an HMAC-SHA256-signed token (2 h expiry).
- The WebSocket upgrade requires a valid token and an allowed `Origin`. Anything else gets 401/403/404, and the socket is destroyed.
- Rate limits: 10 new calls/min per IP, 20 messages/10 s per socket. `maxPayload` about 7 MB. Audio MIME allowlist.
- Typed text input only in `DEMO_MODE`.

## Alternatives considered
- **JWT library**: same idea, adds a dependency. Our token is about 20 lines with `node:crypto` and `timingSafeEqual`.
- **Full login now (OIDC via Keycloak)**: the right end state, but it needs an identity provider to exist. Tracked in ROADMAP.

## Consequences
- 👍 No guessing or hijacking call IDs; cost abuse is bounded.
- 👎 Anyone who can open the page can still *start* a call. **Put it behind officer login or a VPN before real use.**
- ⚠️ The in-memory rate limiter works per process. Use Redis when there are several instances.
