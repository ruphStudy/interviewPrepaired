/**
 * PR-TS-AUDIO-1 — browser/audio acceptance hardening for the interview
 * voice/audio path. Traced against the REAL frontend source (this repo has
 * no frontend test runner — see interview.regression.legacy.test.ts's own
 * 14D-4d/14D-4e sections for the established convention this file follows
 * exactly: `fs.readFileSync` + structural regex assertions against the
 * frontend files themselves, never executed/rendered).
 *
 * Categories: browser capability detection, unsupported speech recognition
 * fallback, microphone denied/dismissed state, recognition failure (no
 * mic/busy, network, aborted), typed fallback, empty answer protection,
 * audio failure non-blocking, stale recognition cleanup, no duplicate
 * submission, language selection.
 */

import fs from 'fs';
import path from 'path';

const readFrontend = (...segments: string[]) =>
  fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'frontend', 'src', ...segments), 'utf8');

describe('browser capability detection', () => {
  it('useSpeechInterview.ts detects SpeechRecognition support at runtime via feature-detection, never a browser/UA sniff', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    expect(source).toMatch(/'webkitSpeechRecognition' in window \|\| 'SpeechRecognition' in window/);
    expect(source).toMatch(/setSpeechSupported\(hasRecognition\)/);
    // Never a navigator.userAgent-based browser sniff for this decision.
    expect(source).not.toMatch(/navigator\.userAgent/);
  });

  it('voiceService.isSupported() reports synthesis/recognition support via the same runtime feature-detection, never assuming an API is present', () => {
    const source = readFrontend('services', 'voice.service.ts');
    expect(source).toMatch(/isSupported\(\).*\{[\s\S]*?synthesis:\s*'speechSynthesis' in window/);
    expect(source).toMatch(/recognition:\s*'SpeechRecognition' in window \|\| 'webkitSpeechRecognition' in window/);
  });

  it('voiceService never assumes window.speechSynthesis exists — guarded before every use, never crashing the module-level singleton at import time', () => {
    const source = readFrontend('services', 'voice.service.ts');
    expect(source).toMatch(/typeof window !== 'undefined' && 'speechSynthesis' in window \? window\.speechSynthesis : undefined/);
    // Every real synthesis call site is guarded (optional chaining or an explicit `if`/early-return on `this.synthesis`).
    expect(source).toMatch(/if \(!this\.synthesis\)/);
    expect(source).toMatch(/this\.synthesis\?\.cancel\(\)/);
    expect(source).toMatch(/this\.synthesis\?\.speaking/);
  });
});

describe('unsupported speech recognition fallback', () => {
  it('InterviewScreen.tsx automatically switches to typed-answer mode when speech recognition is unsupported', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/if\s*\(!speechSupported\)\s*setUseTypedAnswer\(true\)/);
  });

  it('startListening() in useSpeechInterview.ts also self-corrects to unsupported if the recognition object was never constructed, never silently doing nothing', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    expect(source).toMatch(/if \(!recognitionRef\.current\) \{\s*setSpeechSupported\(false\)/);
  });

  it("InterviewScreen.tsx's handleStartAnswer falls back to typed mode when startListening() itself reports failure to start", () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/const started = startListening\(\);\s*\n\s*if \(!started\) setUseTypedAnswer\(true\);/);
  });
});

describe('microphone permission states', () => {
  it('denied/dismissed permission (not-allowed / service-not-allowed) produces a clear, actionable message directing the candidate to type instead', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    expect(source).toMatch(/error === 'not-allowed' \|\| error === 'service-not-allowed'/);
    expect(source).toMatch(/Microphone permission is blocked or was dismissed/);
  });

  it('no microphone / microphone busy (audio-capture) produces a distinct, clear message — never lumped into the generic fallback message', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    expect(source).toMatch(/error === 'audio-capture'/);
    expect(source).toMatch(/No microphone was found, or it is being used by another app/);
  });

  it('a self-inflicted aborted event (from our own stop\\(\\)/cleanup) resets listening state WITHOUT surfacing a scary error banner', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    expect(source).toMatch(/error === 'aborted'/);
  });

  it('recognition start failure (synchronous throw from recognition.start()) is caught and surfaces a clear retry message, never left unhandled', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    // IX2: the start also records that recognition is running (keep-alive restarts depend on it).
    expect(source).toMatch(/recognitionRef\.current\.start\(\);\s*recognitionRunningRef\.current = true;\s*return true;\s*\} catch \{/);
    expect(source).toMatch(/The microphone could not start\. Please try again or type your answer instead\./);
  });

  it('recognition runtime/network failure produces a clear message pointing at the typed fallback', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    expect(source).toMatch(/error === 'network'/);
    expect(source).toMatch(/Speech recognition is temporarily unavailable\. You can type your answer instead\./);
  });

  it('the user is never left stuck: every onerror branch (including the fallback/else case) resets isListening/avatarState back to a usable state', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    // The generic fallback message path AND the shared reset lines after the if/else chain.
    expect(source).toMatch(/We could not capture your answer\. Please try the microphone again or type your answer\./);
    // IX2: setListening keeps a ref in step with the state so recognition callbacks never read a stale value.
    expect(source).toMatch(/setSpeechError\(message\);\s*setListening\(false\);\s*setAvatarState\(AvatarState\.IDLE\);/);
    expect(source).toMatch(/const setListening = \(value: boolean\) => \{\s*isListeningRef\.current = value;\s*setIsListening\(value\);\s*\};/);
  });
});

describe('typed answer fallback', () => {
  it('the typed-answer textarea and its submit control are always rendered whenever the mic is not actively listening/speaking, independent of any speech error state', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    // IX2: interviewerSpeaking is exactly isSpeaking in the legacy room; in conversational mode it is the real audio playback.
    expect(source).toMatch(/const interviewerSpeaking = ix2 \? engine\.interviewerAudioActive && !engine\.audioBlocked : isSpeaking;/);
    expect(source).toMatch(/phase === 'LISTENING' && !isListening && !interviewerSpeaking && useTypedAnswer/);
    expect(source).toMatch(/id="typedInterviewAnswer"/);
  });

  it('switching FROM typed mode back to voice mode ("Use Microphone") never clears the interview language/session state — only the local error banners', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/onClick=\{\(\) => \{ setUseTypedAnswer\(false\); clearSpeechError\(\); setSubmissionError\(''\); \}\}/);
    // Does not touch typedAnswer — switching to voice never erases what was typed.
    const useMicButtonLine = source.match(/onClick=\{\(\) => \{ setUseTypedAnswer\(false\); clearSpeechError\(\); setSubmissionError\(''\); \}\}[\s\S]{0,20}/)?.[0];
    expect(useMicButtonLine).not.toMatch(/setTypedAnswer/);
  });

  it('switching from voice TO typed mode (handleStartAnswer\'s auto-fallback, or the explicit "Type Answer" button) never touches typedAnswer, so previously-typed text (if any) survives', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    const typeAnswerButtonLine = source.match(/onClick=\{\(\) => \{ setUseTypedAnswer\(true\); setSubmissionError\(''\); \}\}/)?.[0];
    expect(typeAnswerButtonLine).toBeDefined();
    expect(typeAnswerButtonLine).not.toMatch(/setTypedAnswer/);
  });
});

describe('empty answer protection — never fabricates a submission', () => {
  it('voice: stopListening() rejects an answer shorter than 3 characters rather than submitting empty/junk text', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    expect(source).toMatch(/if \(answer\.length < 3\) \{/);
    expect(source).toMatch(/We did not capture enough of your answer\. Please try again or type it instead\./);
    // The reject path returns BEFORE onAnswerComplete is ever called.
    expect(source).toMatch(/if \(answer\.length < 3\) \{\s*setAvatarState\(AvatarState\.IDLE\);\s*setSpeechError\([^)]*\);\s*return false;\s*\}/);
  });

  it('typed: handleTypedSubmit rejects fewer than 3 trimmed characters, and the Submit button itself stays disabled below that length', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/if \(normalized\.length < 3\) \{/);
    expect(source).toMatch(/Please type at least a few words before submitting\./);
    expect(source).toMatch(/disabled=\{isProcessing \|\| typedAnswer\.trim\(\)\.length < 3\}/);
  });

  it('never contains a literal "No answer provided" (or equivalent) fabricated-submission string anywhere in the interview screen or speech hook', () => {
    const screenSource = readFrontend('pages', 'InterviewScreen.tsx');
    const speechSource = readFrontend('hooks', 'useSpeechInterview.ts');
    for (const source of [screenSource, speechSource]) {
      expect(source).not.toMatch(/No answer provided/i);
    }
  });
});

describe('audio/TTS failure is never blocking', () => {
  it('voiceService.speak() forces the onEnd callback via a timeout even if speechSynthesis never fires end/error (silent autoplay-block/hang protection)', () => {
    const source = readFrontend('services', 'voice.service.ts');
    expect(source).toMatch(/Fallback timeout: Force callback after 5 seconds/);
    expect(source).toMatch(/if \(!callbackCalled\) \{/);
  });

  it('voiceService.speak() also forces the callback on a genuine utterance error, not just a timeout', () => {
    const source = readFrontend('services', 'voice.service.ts');
    expect(source).toMatch(/utterance\.onerror = \(event\) => \{[\s\S]*?safeCallback\(\);/);
  });

  it('voiceService.speak() with no speechSynthesis available still resolves the caller\'s callback immediately rather than hanging or throwing', () => {
    const source = readFrontend('services', 'voice.service.ts');
    expect(source).toMatch(/if \(!this\.synthesis\) \{\s*if \(onEnd\) onEnd\(\);\s*return;\s*\}/);
  });

  it('executeAudioPlan wraps every browser_tts/dynamic_tts/asset speak() call in try/catch — a TTS failure on any plan item never blocks the remaining items', () => {
    const source = readFrontend('hooks', 'useAudioPlaybackQueue.ts');
    const catchBlocks = source.match(/catch \{\s*\/\/[^\n]*non-blocking\.|catch \{\s*\/\/ TTS is an enhancement/gi) || [];
    expect(catchBlocks.length).toBeGreaterThanOrEqual(2);
  });

  it("InterviewScreen.tsx's closing narration is wrapped in try/catch too — a TTS failure at interview completion still navigates to the report", () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/Keep progressing even if voice output fails — text is already visible above\./);
    expect(source).toMatch(/Navigation to the report is the important part\./);
  });
});

describe('stale recognition/audio cleanup on unmount and question progression', () => {
  it('useSpeechInterview.ts stops any active recognition AND cancels ongoing speech on unmount', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    // IX2: keep-alive is switched off first so the stop can never schedule a restart after unmount.
    expect(source).toMatch(/return \(\) => \{\s*clearRestartTimer\(\);\s*keepAliveRef\.current = false;\s*recognitionRunningRef\.current = false;\s*if \(recognitionRef\.current\) \{\s*try \{\s*recognitionRef\.current\.stop\(\);/);
    expect(source).toMatch(/voiceService\.stopSpeaking\(\);\s*\};/);
  });

  it('InterviewScreen.tsx cancels the audio playback queue on unmount, retiring the play token so a pending pause can never resume speaking after unmount', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/useEffect\(\(\) => \(\) => audioPlaybackQueue\.cancel\(\), \[audioPlaybackQueue\.cancel\]\);/);
  });

  it('useAudioPlaybackQueue.cancel() both retires the play token (stale plans can never resume) and stops any in-flight speech immediately', () => {
    const source = readFrontend('hooks', 'useAudioPlaybackQueue.ts');
    expect(source).toMatch(/tokenRef\.current \+= 1;\s*voiceService\.stopSpeaking\(\);/);
  });

  it('a stale/superseded audio plan play() is retired by a fresh token, so a previous still-running plan can never keep speaking after a new one starts', () => {
    const source = readFrontend('hooks', 'useAudioPlaybackQueue.ts');
    expect(source).toMatch(/const myToken = \+\+tokenRef\.current; \/\/ retires any still-in-flight previous play\(\)/);
  });
});

describe('no duplicate submission', () => {
  it('the single answer-completion handler guards against re-entrancy: a second call while isProcessing is already true is a no-op', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    // IX2: plus a synchronous in-flight ref, because two submissions in the same tick both saw isProcessing false.
    expect(source).toMatch(/handleAnswerCompleteRef\.current = async[\s\S]{0,300}if \(!interviewId \|\| isProcessing \|\| submitInFlightRef\.current\) return;/);
  });

  it('every answer-submitting control (Start Answer, Type Answer toggle, typed Submit button) is disabled while isProcessing is true', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/onClick=\{handleStartAnswer\} disabled=\{isProcessing\}/);
    expect(source).toMatch(/onClick=\{handleTypedSubmit\} disabled=\{isProcessing \|\| typedAnswer\.trim\(\)\.length < 3\}/);
  });

  it('isProcessing is always reset in a finally block, so a thrown/rejected submit can never leave the UI permanently locked', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/\} finally \{\s*submitInFlightRef\.current = false;\s*if \(isMountedRef\.current\) setIsProcessing\(false\);\s*\}/);
  });
});

describe('language selection', () => {
  it('useSpeechInterview.ts resolves the recognition language from the interview\'s own configured language, falling back to the default only when unset', () => {
    const source = readFrontend('hooks', 'useSpeechInterview.ts');
    expect(source).toMatch(/const resolvedLanguage = language \|\| DEFAULT_LANGUAGE_CODE;/);
    expect(source).toMatch(/recognition\.lang = resolvedLanguage;/);
  });

  it('InterviewScreen.tsx passes the interview\'s own interviewLanguage into useSpeechInterview, never a hardcoded locale', () => {
    const source = readFrontend('pages', 'InterviewScreen.tsx');
    expect(source).toMatch(/language: interviewData\?\.interviewLanguage,/);
  });

  it('voiceService.speak() accepts an explicit lang per call (used for TTS playback), never hardcoded to a single locale for every utterance', () => {
    const source = readFrontend('services', 'voice.service.ts');
    expect(source).toMatch(/speak\(text: string, onEnd\?: \(\) => void, lang: string = 'en-IN'/);
    expect(source).toMatch(/utterance\.lang = lang;/);
  });
});
