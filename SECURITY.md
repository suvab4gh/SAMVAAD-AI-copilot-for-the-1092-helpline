# Security policy

SAMVAAD processes calls from people who may be in danger. Please report vulnerabilities **privately**.

## Reporting
- Use GitHub's **"Report a vulnerability"** (Security tab → Advisories). Do not open a public issue.
- Include steps to reproduce and the impact. We aim to reply within 7 days.

## Scope we care most about
- Access to another caller's call (token / WebSocket bypass)
- Leaks of transcripts or personal data (logs, storage, browser)
- Ways to stop a distress call from escalating (prompt injection, parser tricks)
- Cost abuse of AI providers

## Deployment checklist (operators)
- [ ] `NODE_ENV=production`, a strong `SESSION_SECRET`, `DEMO_MODE` unset
- [ ] Behind HTTPS and officer login / VPN (see ADR-0005); behind a proxy set `TRUST_PROXY=1` (and `ALLOWED_ORIGINS` if it rewrites Host)
- [ ] Hosted in India; model servers on your own network
- [ ] Disk encryption for `/app/data`; `RETENTION_DAYS` agreed with the data owner
- [ ] `npm audit --omit=dev` clean; image rebuilt monthly
