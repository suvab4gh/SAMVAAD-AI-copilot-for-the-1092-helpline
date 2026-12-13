# SAMVAAD: Helpline AI Copilot

**An open-source AI assistant for citizen helpline officers, Bengali first.**
It listens to a caller, understands the complaint, reads it back to confirm, and hands the call to a human when it's unsure or the caller is in danger.

> 🧭 Project goal: a learning project built to production standards, so it can become a real product for regional helplines (West Bengal first, other states next).

## What it does (30 seconds)
1. 🎙️ The officer records the caller (Bengali, Hindi, English, or mixed).
2. 📝 Speech becomes text (open-source Whisper server).
3. 🧠 An LLM pulls out the issue, place, urgency and mood (Ollama / vLLM with Sarvam-M, Llama, …).
4. 🔁 It reads back *"আপনি বলছেন বেহালায় জল আসছে না, তাই তো?"*. Yes → registered. No twice → human.
5. 🚨 Danger words (আগুন, বাঁচাও, …), a distressed caller, low confidence, or an AI failure → **straight to a human**, no AI guessing.

## Run it (no keys, no GPU)
```bash
npm install
npm run dev
```
Open http://localhost:3000 and click **Water complaint** or **Fire emergency**.

Needs Node ≥ 22.13.

## Run it with a real open-source LLM
```bash
echo "SESSION_SECRET=$(openssl rand -hex 32)" > .env
```
```bash
docker compose up -d
```
```bash
docker compose exec ollama ollama pull llama3.1:8b
```
Other models: see `.env.example` and [ADR-0002](docs/adr/0002-open-source-openai-compatible-providers.md).

## Commands
| Command | Does |
|---|---|
| `npm run dev` | Server + UI with hot reload |
| `npm test` | 32 tests, about 1 s |
| `npm run check` | types + tests + build (CI runs this) |
| `npm start` | production mode (needs real config, see `.env.example`) |
| `npm run loadtest -- http://localhost:3000 200 2000` | 2,000 simulated calls, 200 at a time (demo mode) |
| `npm run backup -- backup.db` | online, consistent copy of the database |

## Docs
- 🗺️ [Architecture](docs/ARCHITECTURE.md): how the code fits together
- 📈 [Scaling & failure modes](docs/SCALING.md): what breaks, what happens, how far it goes
- 📒 [Change log + learning journal](docs/CHANGELOG.md): what changed, when, why
- ⚖️ [Decisions (ADRs)](docs/adr/README.md): why we chose X over Y
- 🛣️ [Roadmap](docs/ROADMAP.md): what's next
- 🤝 [Contributing](CONTRIBUTING.md) · 🔒 [Security](SECURITY.md)

## Status
⚠️ **Prototype.** Not for real callers until officer login, real STT and an encryption-at-rest setup are in place (see Roadmap).

## License
[Apache-2.0](LICENSE)
