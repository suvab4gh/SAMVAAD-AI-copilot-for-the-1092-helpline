// Language packs: the one place to add a new region/language.
// Words are compared after NFC normalisation + lowercasing (see text.ts).

export type LanguageCode = 'bn-IN' | 'hi-IN' | 'en-IN';

export interface LanguagePack {
  code: LanguageCode;
  name: string; // English name, used in the LLM prompt
  yes: string[]; // single tokens that mean "yes / correct"
  no: string[]; // single tokens that mean "no / wrong" (checked before yes)
  negativeSuffixes?: string[]; // e.g. Bengali past negative -িনি: বুঝিনি, পারিনি
  distress: string[]; // token PREFIXES (আগুন -> আগুনে) or multi-word phrases: force a human hand-off
  distressExact?: string[]; // whole tokens only, for short words that start common words (आग vs आगे)
  messages: { askAgain: string; confirmed: string; escalated: string };
}

export const LANGUAGES: Record<LanguageCode, LanguagePack> = {
  'bn-IN': {
    code: 'bn-IN',
    name: 'Bengali',
    yes: ['হ্যাঁ', 'হ্যা', 'হাঁ', 'হুম', 'ঠিক', 'সঠিক', 'ha', 'haa', 'hya', 'hyan', 'thik'],
    no: ['না', 'নয়', 'নাহ', 'নেই', 'নাই', 'হয়নি', 'ভুল', 'na', 'naa', 'noy', 'nei', 'nai', 'hoyni', 'bhul'],
    negativeSuffixes: ['িনি', 'য়নি'], // বুঝিনি, পারিনি, করিনি, যায়নি (জানি "I know" does NOT match)
    // spelling variants matter: STT and typists often drop the chandrabindu (বাঁচাও -> বাচাও)
    distress: ['বাঁচাও', 'বাচাও', 'বাঁচান', 'বাচান', 'আগুন', 'আগুণ', 'মেরে ফেল', 'খুন', 'রক্ত', 'আত্মহত্যা', 'ধর্ষণ', 'অপহরণ', 'ডুব', 'bachao', 'bachan', 'agun', 'aagun', 'khun'],
    messages: {
      askAgain: 'দুঃখিত, আমি ঠিক বুঝতে পারিনি। দয়া করে আপনার সমস্যাটা আরেকবার বলুন।',
      confirmed: 'ধন্যবাদ। আপনার অভিযোগ নথিভুক্ত হয়েছে।',
      escalated: 'অনুগ্রহ করে লাইনে থাকুন, আমি আপনাকে একজন অফিসারের সাথে যুক্ত করছি।',
    },
  },
  'hi-IN': {
    code: 'hi-IN',
    name: 'Hindi',
    yes: ['हाँ', 'हां', 'जी', 'सही', 'ठीक', 'haan', 'han', 'ji', 'sahi', 'theek'],
    no: ['नहीं', 'नही', 'ना', 'गलत', 'ग़लत', 'nahi', 'nahin', 'nehi', 'galat'],
    distress: ['बचाओ', 'बचाइए', 'मार डाल', 'खून', 'आत्महत्या', 'बलात्कार', 'अपहरण', 'डूब', 'bachaiye'],
    distressExact: ['आग', 'aag'], // prefix would also hit आगे ("ahead")
    messages: {
      askAgain: 'माफ़ कीजिए, मैं ठीक से समझ नहीं पाया। कृपया अपनी समस्या दोबारा बताइए।',
      confirmed: 'धन्यवाद। आपकी शिकायत दर्ज हो गई है।',
      escalated: 'कृपया लाइन पर रहिए, मैं आपको एक अधिकारी से जोड़ रहा हूँ।',
    },
  },
  'en-IN': {
    code: 'en-IN',
    name: 'English',
    yes: ['yes', 'yeah', 'yep', 'correct', 'right', 'ok', 'okay'],
    no: ['no', 'nope', 'not', 'wrong', 'incorrect'],
    distress: ['help me', 'save me', 'kill', 'suicide', 'rape', 'kidnap', 'bleeding', 'dying', 'drowning', 'on fire'],
    distressExact: ['fire'], // not "fired" (lost a job)
    messages: {
      askAgain: 'Sorry, I did not understand. Please describe your problem again.',
      confirmed: 'Thank you. Your complaint has been registered.',
      escalated: 'Please stay on the line, I am connecting you to an officer.',
    },
  },
};

export function isLanguageCode(value: string): value is LanguageCode {
  return value in LANGUAGES;
}
