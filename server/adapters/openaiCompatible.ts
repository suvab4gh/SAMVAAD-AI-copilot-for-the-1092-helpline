// One adapter family for every open-source model server that speaks the OpenAI-compatible HTTP API:
//   LLM  -> Ollama, vLLM, llama.cpp server, LocalAI (e.g. Sarvam-M, Llama, Gemma weights)
//   STT  -> Speaches / faster-whisper-server, LocalAI, vLLM (Whisper models; Bengali = "bn")
//   TTS  -> any server exposing /audio/speech (e.g. an Indic Parler-TTS wrapper)
// Swapping models is a config change, not a code change. See docs/adr/0002.

import { parseAnalysis, type Analysis } from '../domain/analysis';
import type { LanguageCode } from '../domain/languages';
import { buildSystemPrompt } from '../application/prompt';
import type { Audio, CallAnalyzer, Logger, SpeechToText, TextToSpeech } from '../application/ports';
import type { ProviderConfig } from '../config';

/** The provider answered, but refused this input. Not a provider failure. */
export class RejectedInputError extends Error {}

interface Opts extends ProviderConfig {
  timeoutMs: number;
  log: Logger;
}

async function call(opts: Opts, path: string, body: BodyInit, json: boolean): Promise<Response> {
  const res = await fetch(`${opts.baseUrl}${path}`, {
    method: 'POST',
    headers: {
      ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    },
    body,
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  // 400/413/415/422 = the server is fine but rejected this input (e.g. corrupt or silent audio)
  if ([400, 413, 415, 422].includes(res.status)) throw new RejectedInputError(`${path} -> HTTP ${res.status}`);
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res;
}

export class OpenAICompatibleAnalyzer implements CallAnalyzer {
  constructor(private readonly opts: Opts) {}

  async analyze(transcript: string, language: LanguageCode): Promise<Analysis | null> {
    try {
      const res = await call(
        this.opts,
        '/chat/completions',
        JSON.stringify({
          model: this.opts.model,
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: buildSystemPrompt(language) },
            { role: 'user', content: transcript },
          ],
        }),
        true,
      );
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const analysis = parseAnalysis(body.choices?.[0]?.message?.content ?? '');
      if (!analysis) this.opts.log.warn('llm.invalid_output', { model: this.opts.model });
      return analysis;
    } catch (e) {
      this.opts.log.error('llm.failed', { model: this.opts.model, error: String(e) });
      return null; // the state machine escalates to a human
    }
  }
}

export class OpenAICompatibleSTT implements SpeechToText {
  constructor(private readonly opts: Opts) {}

  async transcribe(audio: Audio, language: LanguageCode): Promise<string> {
    const ext = audio.mimeType.split('/')[1] || 'webm';
    const form = new FormData();
    form.append('file', new Blob([audio.data], { type: audio.mimeType }), `speech.${ext}`);
    form.append('model', this.opts.model);
    form.append('language', language.split('-')[0]); // ISO-639-1, e.g. "bn"
    const res = await call(this.opts, '/audio/transcriptions', form, false);
    const body = (await res.json()) as { text?: string };
    return body.text ?? '';
  }
}

export class OpenAICompatibleTTS implements TextToSpeech {
  constructor(private readonly opts: Opts & { voice: string }) {}

  async synthesize(text: string) {
    const res = await call(
      this.opts,
      '/audio/speech',
      JSON.stringify({ model: this.opts.model, input: text, voice: this.opts.voice, response_format: 'wav' }),
      true,
    );
    return { base64: Buffer.from(await res.arrayBuffer()).toString('base64'), mimeType: 'audio/wav' };
  }
}
