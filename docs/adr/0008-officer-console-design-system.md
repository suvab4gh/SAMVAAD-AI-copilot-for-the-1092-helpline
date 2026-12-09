# ADR-0008: Officer console design system

**Date**: 2026-12-09
**Status**: accepted

## Context
The first console was a dark demo screen that showed raw state names (`UNVERIFIED`, `low_confidence`). The users
are call officers and government IT/security staff, many seeing it for the first time, often under stress. They need
to know at a glance **what is happening, what to do next, and why the system did what it did**.

## Decision
- **Layout: app shell.** Top bar (product, connection, demo badge). Left rail: *where am I* (4-step call progress,
  call ID, a "New here?" guide). Main: *what to do now* (one status panel holding the single primary button),
  then the evidence (transcript, AI understanding, audit history).
- **Style: Swiss minimal, light.** Slate neutrals, one blue accent (`sky-700`) for the primary action, and colour
  used only for meaning: amber = waiting on the caller, green = done, red = officer must act. Every colour has text next to it.
- **Type: Atkinson Hyperlegible** (made for low-vision readers), self-hosted, with the OS Bengali font after it.
- **Words, not codes**: every state and escalation reason has a plain sentence; internal names appear only small, in the audit trail.
- **Accessibility**: WCAG AA contrast, visible focus ring, `aria-live` status, `role="meter"` for confidence,
  skip link, keyboard shortcuts (R record / stop, N new call), `prefers-reduced-motion`, no horizontal scroll at 375 px.
- **No call list yet**: a list would show other callers' transcripts. It waits for officer login (ROADMAP).

## Alternatives considered
- **Dark "command centre" look**: it looks impressive but is harder to read for long shifts in bright offices, and lower contrast.
- **A component library (MUI, shadcn/ui)**: too much code for one screen. Tailwind plus a few local components is enough.
- **Google Fonts link**: breaks the strict CSP and sends every officer's IP to a third party.

## Consequences
- 👍 A first-time officer can follow a call without training; auditors see why every escalation happened.
- 👎 English UI labels only for now (the caller-facing text is already Bengali). Officer UI translation is on the roadmap.
- ⚠️ Test with real officers before go-live; wording beats visuals here.
