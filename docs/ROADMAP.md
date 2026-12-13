# Roadmap

Ordered by "what blocks a real pilot first". Each item names the open-source piece to use.

## Next: before any real caller
- [ ] **Officer login**: OIDC via **Keycloak** (Apache-2.0). Replaces "anyone with the page can start a call" (ADR-0005).
- [ ] **Real STT for Bengali**: run **Speaches / faster-whisper** (MIT) and set `STT_*`. Then add an adapter for **AI4Bharat IndicConformer** (better Indic accuracy).
- [ ] **Local LLM**: Ollama or vLLM with **Sarvam-M** (Apache-2.0 open weights) or Llama 3.x. Measure JSON validity and latency on 50 sample calls.
- [ ] **Native-speaker review** of the Bengali yes/no and distress word lists, including Kolkata colloquial and romanised forms.
- [ ] **Encrypt data at rest** (disk encryption on the host, or SQLCipher).
- [ ] **Rename**: Sarvam sells a product called "Samvaad". Pick a distinct name before any public launch.

## Then: make it a product
- [ ] **Escalation inbox**: a page listing ESCALATED calls with transcript and AI notes, for the human officer.
- [ ] **PII redaction before the LLM**: **Microsoft Presidio** (MIT) sidecar with custom Aadhaar/phone recognisers for Bengali.
- [ ] **Voice activity detection**: Silero VAD or WebRTC VAD, for auto-stop on silence (check the license).
- [ ] **Bengali TTS**: **AI4Bharat Indic Parler-TTS** (Apache-2.0) behind an `/audio/speech` wrapper.
- [ ] **Observability**: OpenTelemetry traces + self-hosted **Langfuse** (MIT core) for LLM quality.
- [ ] **Postgres** repository when running more than one instance.

## Later: scale and integrate
- [ ] **Telephony**: **jambonz** (MIT core) or Asterisk to take real phone calls (SIP → our WebSocket).
- [ ] **Integrations**: CPGRAMS / state grievance portal, 112 ERSS hand-off.
- [ ] **More regions**: Odia, Assamese, Santali packs (eastern India first).
- [ ] **Bhashini / VoicERA adapter**: government-endorsed open stack (positions us as a product on top, not a rival).
- [ ] **Evaluation set**: 200 anonymised, consented call transcripts with expected intents, run in CI.
