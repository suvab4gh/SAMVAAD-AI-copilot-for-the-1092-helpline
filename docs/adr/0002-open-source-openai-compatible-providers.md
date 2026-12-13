# ADR-0002: Open-source models behind the OpenAI-compatible API

**Date**: 2026-12-09
**Status**: accepted

## Context
v0.1 used Google Gemini (`gemini-1.5-flash`, now retired) and Bhashini.
- Government helpline audio is sensitive personal data, and buyers expect it to stay in India (DPDP Act 2023, MeitY cloud rules).
- The project should be open source and runnable by anyone without paid keys.
- We want Sarvam's Indian-language strength without being locked to one vendor.

## Decision
Every AI capability goes through the **OpenAI-compatible HTTP API**, which open-source servers implement:

| Port | Endpoint | Open-source servers |
|---|---|---|
| `CallAnalyzer` (LLM) | `POST /chat/completions` | Ollama, vLLM, llama.cpp, LocalAI. Models: **Sarvam-M** (open weights), Llama 3.x, Gemma |
| `SpeechToText` | `POST /audio/transcriptions` | Speaches / faster-whisper-server, LocalAI, vLLM (Whisper knows Bengali `bn`) |
| `TextToSpeech` | `POST /audio/speech` | Any wrapper exposing this, e.g. around AI4Bharat Indic Parler-TTS |

Choosing a model is **config** (`LLM_BASE_URL`, `LLM_MODEL`…), not code.
`mock` providers let the app run with no model at all (`DEMO_MODE=1`).
The project is licensed **Apache-2.0**: permissive, with an explicit patent grant, which suits government and partner adoption.

## Alternatives considered
- **Keep Gemini**: closed and foreign-hosted; the model ID had already broken.
- **Sarvam cloud SDK only**: good Bengali, but vendor lock-in. Its docs could not be checked from this environment. If Sarvam's cloud chat API is OpenAI-compatible (likely, unverified), it works through this same adapter.
- **Bhashini only**: government-backed and free, but needs registration. It is kept as a future adapter (see ROADMAP).
- **MIT license**: simpler, but has no patent grant.

## Consequences
- 👍 Runs fully offline / on-prem (`docker compose up` with Ollama).
- 👍 Model swaps are a config change; A/B tests are easy.
- 👎 Self-hosting good STT/LLM needs a GPU for real-time latency.
- ⚠️ Whisper's Bengali accuracy is OK, not great. AI4Bharat IndicConformer is better but needs a custom adapter (ROADMAP).
- ⚠️ Small open models may answer with invalid JSON. `parseAnalysis()` rejects it, and the call escalates to a human.
