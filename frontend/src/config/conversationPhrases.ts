import { DEFAULT_LANGUAGE_CODE } from './languages';

/**
 * Interview Experience 2.0 — the fixed interviewer phrases the conversational
 * engine asks the server to voice (POST /interview/:id/audio with
 * `{ kind: 'phrase', phraseId }`). The server resolves the text from its own
 * PHRASE_LIBRARY, so the ids below must exist there; the local `text` is used
 * ONLY when the server cannot answer at all (network failure), for the
 * on-screen reminder caption and the emergency browser-voice fallback.
 */
export type ConversationPhraseKey = 'greeting' | 'closing' | 'reminder1' | 'reminder2';

interface ConversationPhrase {
  phraseId: string;
  text: Record<string, string>;
}

export const CONVERSATION_PHRASES: Record<ConversationPhraseKey, ConversationPhrase> = {
  greeting: {
    phraseId: 'welcome_neutral_greeting',
    text: {
      'en-IN': "Hi, good to meet you. I'll ask you a few questions and we'll take them one at a time — take your time with your answers.",
      'hi-IN': 'नमस्ते, आपसे मिलकर अच्छा लगा. मैं आपसे कुछ सवाल पूछूंगा और हम उन्हें एक-एक करके लेंगे — अपने जवाबों के लिए अपना समय लीजिए.',
      'mr-IN': 'नमस्कार, तुम्हाला भेटून आनंद झाला. मी तुम्हाला काही प्रश्न विचारेन आणि आपण ते एक-एक करून घेऊ — तुमच्या उत्तरांसाठी तुमचा वेळ घ्या.',
    },
  },
  closing: {
    phraseId: 'closing_report_ready_shortly',
    text: {
      'en-IN': "Alright, that's all for this interview. Your feedback and report will be ready shortly.",
      'hi-IN': 'ठीक है, इस इंटरव्यू के लिए बस इतना ही. आपकी फीडबैक और रिपोर्ट जल्द ही तैयार हो जाएगी.',
      'mr-IN': 'ठीक आहे, या मुलाखतीसाठी एवढंच. तुमचा अभिप्राय आणि अहवाल लवकरच तयार होईल.',
    },
  },
  // Texts mirror backend PHRASE_LIBRARY (category REMINDER) so the caption matches the voiced phrase.
  reminder1: {
    phraseId: 'reminder_take_your_time',
    text: {
      'en-IN': "Take your time. Whenever you're ready, go ahead with your answer.",
      'hi-IN': 'आराम से सोचिए. जब आप तैयार हों, अपना जवाब शुरू कीजिए.',
      'mr-IN': 'निवांत विचार करा. तुम्ही तयार असाल तेव्हा तुमचं उत्तर सुरू करा.',
    },
  },
  reminder2: {
    phraseId: 'reminder_im_listening',
    text: {
      'en-IN': "Whenever you're ready, I'm listening.",
      'hi-IN': 'जब भी आप तैयार हों, मैं सुन रहा हूँ.',
      'mr-IN': 'तुम्ही तयार असाल तेव्हा सांगा, मी ऐकतोय.',
    },
  },
};

export function getConversationPhrase(key: ConversationPhraseKey, language: string | undefined): { phraseId: string; text: string } {
  const phrase = CONVERSATION_PHRASES[key];
  return { phraseId: phrase.phraseId, text: phrase.text[language || ''] ?? phrase.text[DEFAULT_LANGUAGE_CODE] };
}

/** Reminder `index` 0, 1, ... maps to reminder1, reminder2 (the last one repeats). */
export function getReminderPhrase(index: number, language: string | undefined): { phraseId: string; text: string } {
  return getConversationPhrase(index <= 0 ? 'reminder1' : 'reminder2', language);
}

/** Short on-screen guidance for the conversational room (never spoken). */
export const CONVERSATION_UI_TEXT = {
  autoListenIntro: 'Your interviewer will listen automatically after each question. Just start speaking when you are ready.',
  micDenied: 'Microphone access is blocked, so your interviewer cannot listen automatically. Allow microphone access in your browser, or use Start Answer or type your answer.',
  micUnavailable: 'No microphone is available, so your interviewer cannot listen automatically. Type your answer instead.',
  recognitionUnsupported: 'Automatic listening is not supported in this browser. Type your answer, or use a browser with speech recognition.',
  autoplayBlocked: 'Your browser paused the interviewer audio.',
} as const;
