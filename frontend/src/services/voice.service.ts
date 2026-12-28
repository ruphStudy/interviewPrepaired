export class VoiceService {
  // Genuinely undefined on any runtime without the Web Speech Synthesis API
  // (e.g. very old/unsupported browsers) — never assumed present. This
  // service is a module-level singleton constructed at import time, so a
  // constructor that assumed `window.speechSynthesis` always exists would
  // crash the ENTIRE app bundle on any such runtime, not just the interview
  // page. Every method below checks this before touching it and degrades
  // safely (a no-op / an immediately-resolved callback) rather than throwing.
  private synthesis: SpeechSynthesis | undefined;
  private recognition: any; // SpeechRecognition
  private voices: SpeechSynthesisVoice[] = [];

  constructor() {
    this.synthesis = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : undefined;
    if (this.synthesis) {
      this.initializeVoices();
    } else {
      console.warn('⚠️ speechSynthesis is not available in this browser — voice output will be skipped, text remains the authoritative fallback.');
    }

    // Initialize Speech Recognition
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SpeechRecognition) {
      this.recognition = new SpeechRecognition();
      this.recognition.continuous = true;
      this.recognition.interimResults = true;
      this.recognition.lang = 'en-IN'; // Indian English
      console.log('🎤 Speech Recognition initialized with Indian English (en-IN)');
    }
  }

  private initializeVoices() {
    if (!this.synthesis) return;
    const synthesis = this.synthesis;

    // Try to load voices immediately
    this.voices = synthesis.getVoices();

    if (this.voices.length > 0) {
      console.log('✅ Voices loaded immediately:', this.voices.length);
      this.logAvailableVoices();
    } else {
      // Wait for voices to be loaded
      console.log('⏳ Waiting for voices to load...');
      synthesis.addEventListener('voiceschanged', () => {
        this.voices = synthesis.getVoices();
        console.log('✅ Voices loaded:', this.voices.length);
        this.logAvailableVoices();
      });
    }
  }

  private logAvailableVoices() {
    const indianVoices = this.voices.filter(v => 
      v.lang === 'en-IN' || v.lang === 'en_IN' || 
      v.name.toLowerCase().includes('ravi') || 
      v.name.toLowerCase().includes('lekha') ||
      v.name.toLowerCase().includes('neerja') ||
      v.name.toLowerCase().includes('india')
    );

    if (indianVoices.length > 0) {
      console.log('🇮🇳 Indian English voices available:');
      indianVoices.forEach(v => console.log(`   ✓ ${v.name} (${v.lang})`));
    } else {
      console.warn('⚠️ No Indian English voices found. Install them from system settings.');
      console.log('📝 Fallback: Will use UK/US English voices');
    }
  }

  /**
   * Picks a voice for the given language: exact lang match, then base-language
   * prefix match (e.g. "hi" matches "hi-IN"), then the previous Indian/UK/US
   * English fallback chain (used as-is for English, and as a last resort for
   * languages with no matching installed voice at all).
   */
  private selectBestVoice(targetLang: string = 'en-IN'): SpeechSynthesisVoice | null {
    // Ensure voices are loaded
    if (this.voices.length === 0 && this.synthesis) {
      this.voices = this.synthesis.getVoices();
      if (this.voices.length > 0) {
        console.log('🔄 Voices loaded on-demand:', this.voices.length);
      }
    }

    if (this.voices.length === 0) {
      console.warn('⚠️ No voices available yet');
      return null;
    }

    const baseLang = targetLang.split('-')[0].toLowerCase();

    if (baseLang !== 'en') {
      // Exact match, then same base language (e.g. any "hi-*" for "hi-IN").
      const voice =
        this.voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ||
        this.voices.find((v) => v.lang.toLowerCase().startsWith(baseLang));

      if (voice) {
        console.log(`🎯 Selected: ${targetLang} -`, voice.name, '(' + voice.lang + ')');
        return voice;
      }

      console.warn(`⚠️ No ${targetLang} voice installed — falling back to English voice (text will still be ${targetLang}).`);
    }

    // English (or fallback when no voice exists for the selected language)
    // Priority 1: Indian English voices
    let voice = this.voices.find(v => v.lang === 'en-IN') ||
                this.voices.find(v => v.lang === 'en_IN') ||
                this.voices.find(v => v.name.toLowerCase().includes('ravi')) ||
                this.voices.find(v => v.name.toLowerCase().includes('lekha')) ||
                this.voices.find(v => v.name.toLowerCase().includes('neerja')) ||
                this.voices.find(v => v.name.toLowerCase().includes('india'));

    if (voice) {
      console.log('🎯 Selected: 🇮🇳 Indian English -', voice.name, '(' + voice.lang + ')');
      return voice;
    }

    // Priority 2: UK English (closer to Indian accent)
    voice = this.voices.find(v => v.lang === 'en-GB' && v.name.includes('Google')) ||
            this.voices.find(v => v.lang === 'en-GB');

    if (voice) {
      console.log('🎯 Selected: 🇬🇧 UK English (fallback) -', voice.name, '(' + voice.lang + ')');
      return voice;
    }

    // Priority 3: Any Google English voice
    voice = this.voices.find(v => v.lang.startsWith('en') && v.name.includes('Google'));

    if (voice) {
      console.log('🎯 Selected: 🌐 Google English -', voice.name, '(' + voice.lang + ')');
      return voice;
    }

    // Priority 4: Any English voice
    voice = this.voices.find(v => v.lang.startsWith('en'));

    if (voice) {
      console.log('🎯 Selected: 🗣️ Default English -', voice.name, '(' + voice.lang + ')');
      return voice;
    }

    console.error('❌ No English voices found! Available voices:', this.voices.map(v => `${v.name} (${v.lang})`).slice(0, 5));
    return null;
  }

  // Text to Speech
  //
  // Phase 9D — `options.rate`/`options.pitch` are ADDITIVE: every pre-Phase-9
  // call site omits `options`, so `rate`/`pitch` fall back to the exact
  // 0.9/1.0 values this method has always hardcoded — zero behavior change
  // for any existing caller. Only the new presentation-plan audio queue
  // (hooks/useAudioPlaybackQueue.ts, via utils/audioPlanBuilder.ts's bounded
  // per-segment-category presets in config/voiceDynamics.ts) ever passes
  // `options` explicitly.
  speak(text: string, onEnd?: () => void, lang: string = 'en-IN', options?: { rate?: number; pitch?: number }): void {
    // No speechSynthesis in this runtime — text is already the authoritative
    // fallback (it's on screen regardless), so just resolve the caller's
    // callback immediately rather than attempting/throwing.
    if (!this.synthesis) {
      if (onEnd) onEnd();
      return;
    }
    const synthesis = this.synthesis;

    // Cancel any ongoing speech
    synthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;

    // Log current state
    console.log(`🔊 Speaking in ${lang} (${this.voices.length} voices available)`);

    // Select best available voice for the selected language
    const selectedVoice = this.selectBestVoice(lang);

    if (selectedVoice) {
      utterance.voice = selectedVoice;
    } else {
      console.warn('⚠️ Using default system voice (no voice selected)');
    }

    // Voice parameters
    utterance.rate = options?.rate ?? 0.9;   // Slightly slower for clarity by default
    utterance.pitch = options?.pitch ?? 1.0; // Natural pitch by default
    utterance.volume = 1.0; // Full volume

    // Critical fix: Ensure callback is ALWAYS called
    let callbackCalled = false;
    const safeCallback = () => {
      if (!callbackCalled && onEnd) {
        callbackCalled = true;
        console.log('✅ Speech completed');
        onEnd();
      }
    };

    if (onEnd) {
      utterance.onend = safeCallback;
      utterance.onerror = (event) => {
        console.error('❌ Speech error:', event);
        safeCallback(); // Call callback even on error
      };

      // Fallback timeout: Force callback after 5 seconds
      const estimatedDuration = Math.max(text.length * 50, 5000); // ~50ms per character, min 5s
      setTimeout(() => {
        if (!callbackCalled) {
          console.warn('⏰ Speech timeout - forcing callback');
          safeCallback();
        }
      }, estimatedDuration);
    }

    synthesis.speak(utterance);
  }

  /** Interview Experience 2.0 — whether the emergency browser-voice fallback can speak at all. */
  isSynthesisAvailable(): boolean {
    return !!this.synthesis;
  }

  /**
   * Interview Experience 2.0 — EMERGENCY fallback only (the interviewer voice
   * normally comes from server audio). Unlike `speak`, this reports the real
   * utterance lifecycle so the avatar can follow it: `onStart` on the engine's
   * own start event, `onEnd` once, `onError` (with the engine's error code) once.
   * A generous watchdog ends a stuck utterance (some engines never fire `end`).
   * Returns a cancel function; cancelling never calls back.
   */
  speakWithEvents(
    text: string,
    lang: string = 'en-IN',
    handlers: { onStart?: () => void; onEnd?: () => void; onError?: (code: string) => void } = {}
  ): () => void {
    if (!this.synthesis) {
      handlers.onError?.('unavailable');
      return () => undefined;
    }
    const synthesis = this.synthesis;
    synthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    const voice = this.selectBestVoice(lang);
    if (voice) utterance.voice = voice;
    utterance.rate = 0.9;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    let settled = false;
    const watchdog: { id?: ReturnType<typeof setTimeout> } = {};
    const settle = (fn?: () => void) => {
      if (settled) return;
      settled = true;
      if (watchdog.id !== undefined) clearTimeout(watchdog.id);
      fn?.();
    };
    utterance.onstart = () => {
      if (!settled) handlers.onStart?.();
    };
    utterance.onend = () => settle(handlers.onEnd);
    utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
      const code = event?.error ? String(event.error) : 'unknown';
      settle(() => handlers.onError?.(code));
    };
    watchdog.id = setTimeout(() => settle(handlers.onEnd), Math.max(8000, text.length * 90));
    synthesis.speak(utterance);
    return () => {
      settle();
      synthesis.cancel();
    };
  }

  stopSpeaking(): void {
    this.synthesis?.cancel();
  }

  isSpeaking(): boolean {
    return this.synthesis?.speaking ?? false;
  }

  // Speech to Text
  startListening(
    onResult: (transcript: string, isFinal: boolean) => void,
    onError?: (error: any) => void
  ): void {
    if (!this.recognition) {
      console.error('Speech recognition not supported');
      if (onError) {
        onError(new Error('Speech recognition not supported'));
      }
      return;
    }

    this.recognition.onresult = (event: any) => {
      let interimTranscript = '';
      let finalTranscript = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalTranscript += transcript + ' ';
        } else {
          interimTranscript += transcript;
        }
      }

      if (finalTranscript) {
        onResult(finalTranscript.trim(), true);
      } else if (interimTranscript) {
        onResult(interimTranscript, false);
      }
    };

    this.recognition.onerror = (event: any) => {
      console.error('Speech recognition error:', event.error);
      if (onError) {
        onError(event.error);
      }
    };

    this.recognition.start();
  }

  stopListening(): void {
    if (this.recognition) {
      this.recognition.stop();
    }
  }

  isListening(): boolean {
    return this.recognition && this.recognition.started;
  }

  isSupported(): { synthesis: boolean; recognition: boolean } {
    return {
      synthesis: 'speechSynthesis' in window,
      recognition: 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window,
    };
  }

  // Debug: List all available voices
  listAllVoices(): void {
    console.log('\n' + '='.repeat(80));
    console.log('🗣️  ALL AVAILABLE VOICES');
    console.log('='.repeat(80));
    
    if (this.voices.length === 0 && this.synthesis) {
      this.voices = this.synthesis.getVoices();
    }

    const grouped: { [key: string]: SpeechSynthesisVoice[] } = {};
    this.voices.forEach(voice => {
      if (!grouped[voice.lang]) grouped[voice.lang] = [];
      grouped[voice.lang].push(voice);
    });

    // Indian voices
    const indianLangs = ['en-IN', 'en_IN'];
    const hasIndian = indianLangs.some(lang => grouped[lang]?.length > 0);
    
    if (hasIndian) {
      console.log('\n🇮🇳 INDIAN ENGLISH (Will be used):');
      indianLangs.forEach(lang => {
        grouped[lang]?.forEach(v => console.log(`  ✅ ${v.name} (${v.lang})`));
      });
    } else {
      console.log('\n❌ NO INDIAN ENGLISH VOICES');
      console.log('   Install from:');
      console.log('   • macOS: System Settings → Accessibility → Spoken Content → Manage Voices');
      console.log('   • Windows: Settings → Time & Language → Speech → Manage voices');
    }

    // UK English
    if (grouped['en-GB']) {
      console.log('\n🇬🇧 UK ENGLISH (Good fallback):');
      grouped['en-GB'].forEach(v => console.log(`  • ${v.name}`));
    }

    // US English
    if (grouped['en-US']) {
      console.log('\n🇺🇸 US ENGLISH (Last resort):');
      grouped['en-US'].slice(0, 3).forEach(v => console.log(`  • ${v.name}`));
      if (grouped['en-US'].length > 3) {
        console.log(`  ... and ${grouped['en-US'].length - 3} more`);
      }
    }

    console.log('\n' + '='.repeat(80) + '\n');
  }
}

export const voiceService = new VoiceService();
