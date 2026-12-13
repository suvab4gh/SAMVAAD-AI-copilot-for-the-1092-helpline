// Offline providers for demos, tests and first-time contributors (no GPU, no API key).
// Only allowed when DEMO_MODE=1 (enforced in config.ts).

import type { Analysis } from '../domain/analysis';
import type { CallAnalyzer, SpeechToText, TextToSpeech } from '../application/ports';

export const SAMPLE_WATER = 'আমাদের বেহালার পাড়ায় দুই মাস ধরে জল আসছে না';
export const SAMPLE_FIRE = 'বাড়িতে আগুন লেগেছে, আমার বাচ্চা ভেতরে আটকে আছে!';

export const mockSTT: SpeechToText = {
  transcribe: async () => SAMPLE_WATER,
};

export const noTTS: TextToSpeech = {
  synthesize: async () => null, // the browser's speechSynthesis reads the text instead
};

/** Tiny rule-based stand-in for the LLM so the whole flow runs without a model. */
export const mockAnalyzer: CallAnalyzer = {
  analyze: async (transcript): Promise<Analysis> => {
    const water = /জল|পানি|पानी|water/i.test(transcript);
    return {
      intent: water ? 'water_issue' : 'general_query',
      entities: { location: /বেহালা/.test(transcript) ? 'Behala' : null, issue_type: water ? 'no_water_supply' : null, duration: null },
      sentiment: 'frustrated',
      urgency: water ? 'high' : 'medium',
      confidence: water ? 85 : 50,
      language_detected: /[ঀ-৿]/.test(transcript) ? 'bengali' : 'unknown',
      verification_question: water
        ? 'আপনি বলছেন আপনার এলাকায় জল আসছে না, তাই তো? হ্যাঁ বা না বলুন।'
        : 'আপনি একটি সমস্যার কথা বলছেন, তাই তো? হ্যাঁ বা না বলুন।',
    };
  },
};
