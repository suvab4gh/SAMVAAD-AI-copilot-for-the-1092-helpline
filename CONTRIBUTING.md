# Contributing

Thanks for helping! This project handles citizens in distress, so **correctness and privacy come first.**

## Setup (2 minutes, no API keys)
```bash
npm install
npm run dev        # http://localhost:3000, mock AI, demo buttons
npm run check      # types + tests + build: must pass before a PR
```
Requires Node ≥ 22.13.

## Ground rules
1. **Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).** Keep the layers: domain has no I/O, and adapters implement ports.
2. **Tests with every change.** Domain rules → `server/domain/domain.test.ts`. Use cases → `callService.test.ts` with fakes.
3. **Log the change** in [docs/CHANGELOG.md](docs/CHANGELOG.md) (When · What · Why · Where · Learn).
4. **Big decision?** (new dependency, provider, storage, safety rule) → write an ADR in `docs/adr/`.
5. **Never commit real call data**, `.env`, or `data/`. Use synthetic Bengali examples.
6. **Prefer no new dependency.** If you need one, say why in the PR.

## Good first issues
- Add phrases to a language pack (native speakers very welcome: Bengali, Hindi, Odia, Assamese).
- Write an adapter for a new open-source STT/TTS server.
- Improve accessibility of the officer console.

## Commit style
[Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`.
