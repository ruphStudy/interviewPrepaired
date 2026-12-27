/**
 * Phase 2D (QA-BL-030) — behavioural companions to interview.voiceAudioHardening.test.ts and the
 * reduced-motion source-text checks in interview.regression.legacy.test.ts.
 *
 * The frontend has no test runner yet (UI phase), so those suites only regex-match frontend source. Here the
 * REAL frontend modules are executed instead: each file is transpiled with the backend's own TypeScript
 * compiler (type-only imports are erased, nothing is type-checked) and run with explicit browser stand-ins
 * injected as globals (`window`, `SpeechSynthesisUtterance`, a silent `console`). Relative imports are loaded
 * the same way; `react` is replaced by a minimal hook stand-in so a hook's returned callbacks can be driven
 * directly. No DOM, no network, no provider. The structural suites are kept: they still guard the JSX-level
 * wiring (button rendering, typed-answer fallback) that cannot run without a browser renderer.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

const FRONTEND_SRC = path.join(__dirname, '..', '..', '..', '..', 'frontend', 'src');

type Globals = Record<string, unknown>;
type ModuleExports = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- exports of a dynamically loaded module

/** Loads a frontend module (and its relative imports) with the given browser stand-ins as globals. */
function loadFrontend(relative: string, globals: Globals, stubs: Record<string, unknown> = {}): ModuleExports {
  const cache = new Map<string, { exports: ModuleExports }>();
  const names = Object.keys(globals);

  const resolveFile = (base: string): string => {
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    throw new Error(`cannot resolve frontend module ${base}`);
  };

  const load = (file: string): ModuleExports => {
    const cached = cache.get(file);
    if (cached) return cached.exports;
    const source = fs.readFileSync(file, 'utf8');
    const { outputText } = ts.transpileModule(source, {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
    });
    const module = { exports: {} as ModuleExports };
    cache.set(file, module);
    const localRequire = (spec: string): unknown => {
      if (spec in stubs) return stubs[spec];
      if (spec.startsWith('.')) return load(resolveFile(path.resolve(path.dirname(file), spec)));
      throw new Error(`unexpected non-relative import "${spec}" from ${path.relative(FRONTEND_SRC, file)}: add a stub`);
    };
    // The module body sees only the injected globals plus the standard JS globals of this test realm.
    const run = new Function('exports', 'require', 'module', ...names, outputText);
    run(module.exports, localRequire, module, ...names.map((n) => globals[n]));
    return module.exports;
  };

  return load(resolveFile(path.join(FRONTEND_SRC, relative)));
}

const silentConsole = { log: jest.fn(), warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() };

/** A minimal, controllable Web Speech synthesis stand-in. */
function fakeSynthesis(voices: Array<{ name: string; lang: string }> = []) {
  const spoken: FakeUtterance[] = [];
  return {
    spoken,
    speaking: false,
    getVoices: () => voices,
    addEventListener: jest.fn(),
    cancel: jest.fn(),
    speak: jest.fn((u: FakeUtterance) => spoken.push(u)),
  };
}

class FakeUtterance {
  lang = '';
  voice: unknown = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(public text: string) {}
}

function loadVoiceService(window: Globals) {
  return loadFrontend('services/voice.service.ts', { window, SpeechSynthesisUtterance: FakeUtterance, console: silentConsole }).voiceService;
}

describe('voice.service.ts — runtime capability detection and never-blocking TTS (executed)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('[TC-VOICE-P2D-001] with no speechSynthesis and no SpeechRecognition the module loads without throwing, reports both unsupported, resolves speak() callbacks immediately and reports a recognition error instead of doing nothing', () => {
    const voice = loadVoiceService({});
    expect(voice.isSupported()).toEqual({ synthesis: false, recognition: false });

    const onEnd = jest.fn();
    expect(() => voice.speak('Hello there', onEnd)).not.toThrow();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(() => voice.stopSpeaking()).not.toThrow();
    expect(voice.isSpeaking()).toBe(false);

    const onError = jest.fn();
    voice.startListening(jest.fn(), onError);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0][0])).toMatch(/not supported/i);
  });

  it('[TC-VOICE-P2D-002] recognition support is feature-detected: the prefixed webkitSpeechRecognition alone counts as supported', () => {
    class FakeRecognition {
      start = jest.fn();
      stop = jest.fn();
    }
    const voice = loadVoiceService({ webkitSpeechRecognition: FakeRecognition });
    expect(voice.isSupported()).toEqual({ synthesis: false, recognition: true });
  });

  it('[TC-VOICE-P2D-003] if the browser never fires end/error (autoplay block or hang), speak() forces the callback exactly once after max(50 ms per character, 5 s)', () => {
    jest.useFakeTimers();
    const synthesis = fakeSynthesis();
    const voice = loadVoiceService({ speechSynthesis: synthesis });
    const onEnd = jest.fn();
    voice.speak('short', onEnd);
    expect(synthesis.speak).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(4_999);
    expect(onEnd).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    // A late `end` after the forced callback never calls it a second time.
    synthesis.spoken[0].onend?.();
    jest.advanceTimersByTime(60_000);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('[TC-VOICE-P2D-004] a genuine utterance error resolves the callback once, and the fallback timer never fires it again', () => {
    jest.useFakeTimers();
    const synthesis = fakeSynthesis();
    const voice = loadVoiceService({ speechSynthesis: synthesis });
    const onEnd = jest.fn();
    voice.speak('x'.repeat(200), onEnd);
    synthesis.spoken[0].onerror?.({ error: 'synthesis-failed' });
    expect(onEnd).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(200 * 50 + 1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('[TC-VOICE-P2D-005] the spoken language is per call: a Hindi utterance is tagged hi-IN and gets an installed Hindi voice; the default stays en-IN', () => {
    const voices = [
      { name: 'Google UK English', lang: 'en-GB' },
      { name: 'Lekha', lang: 'hi-IN' },
      { name: 'Rishi', lang: 'en-IN' },
    ];
    const synthesis = fakeSynthesis(voices);
    const voice = loadVoiceService({ speechSynthesis: synthesis });
    voice.speak('Namaste', undefined, 'hi-IN');
    voice.speak('Hello');
    expect(synthesis.spoken.map((u) => [u.lang, (u.voice as { lang: string } | null)?.lang])).toEqual([
      ['hi-IN', 'hi-IN'],
      ['en-IN', 'en-IN'],
    ]);
    // Each new utterance cancels any ongoing speech first (no overlapping audio).
    expect(synthesis.cancel).toHaveBeenCalledTimes(2);
  });
});

/** Minimal React hook stand-in: refs are plain objects and callbacks are returned as-is (single "render"). */
const reactStub = {
  useRef: <T>(initial: T) => ({ current: initial }),
  useCallback: <F>(fn: F) => fn,
};

function loadPlaybackQueue(window: Globals = {}) {
  const win = { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), ...window };
  return loadFrontend('hooks/useAudioPlaybackQueue.ts', { window: win, SpeechSynthesisUtterance: FakeUtterance, console: silentConsole }, { react: reactStub });
}

describe('useAudioPlaybackQueue.ts — a TTS failure never blocks the plan, and stale plans are retired (executed)', () => {
  const plan = [
    { type: 'browser_tts', text: 'one' },
    { type: 'asset', fallbackText: 'two' },
    { type: 'dynamic_tts', text: 'three' },
    { type: 'silence' },
    { type: 'browser_tts', text: 'four' },
  ];

  it('[TC-VOICE-P2D-006] executeAudioPlan keeps going when speak() rejects on browser_tts, asset and dynamic_tts items, and completes the plan', async () => {
    const { executeAudioPlan } = loadPlaybackQueue();
    const attempted: string[] = [];
    const speak = jest.fn(async (text: string) => {
      attempted.push(text);
      throw new Error('TTS engine crashed');
    });
    const ended: string[] = [];
    const outcome = await executeAudioPlan(plan, { isCurrent: () => true, speak, onItemEnd: (i: { type: string }) => ended.push(i.type) });
    expect(outcome).toBe('completed');
    expect(attempted).toEqual(['one', 'two', 'three', 'four']);
    expect(ended).toEqual(['browser_tts', 'asset', 'dynamic_tts', 'silence', 'browser_tts']);
  });

  it('[TC-VOICE-P2D-007] cancel() retires the in-flight plan (no further item is spoken) and stops speech; a newer play() supersedes an older one', async () => {
    const synthesis = fakeSynthesis();
    const { useAudioPlaybackQueue } = loadFrontend(
      'hooks/useAudioPlaybackQueue.ts',
      { window: { speechSynthesis: synthesis, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) }, SpeechSynthesisUtterance: FakeUtterance, console: silentConsole },
      { react: reactStub }
    );
    const queue = useAudioPlaybackQueue();

    // cancel() during the first item: the remaining items never speak.
    const spokenA: string[] = [];
    let release: () => void = () => undefined;
    const speakA = jest.fn((text: string) => {
      spokenA.push(text);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const runA = queue.play(plan, { isCurrent: () => true, speak: speakA });
    await Promise.resolve();
    queue.cancel();
    release();
    expect(await runA).toBe('cancelled');
    expect(spokenA).toEqual(['one']);
    expect(synthesis.cancel).toHaveBeenCalled();

    // A second play() retires the first one at its next checkpoint.
    const spokenB: string[] = [];
    let releaseB: () => void = () => undefined;
    const runB = queue.play(plan, {
      isCurrent: () => true,
      speak: (text: string) => {
        spokenB.push(text);
        return new Promise<void>((resolve) => {
          releaseB = resolve;
        });
      },
    });
    await Promise.resolve();
    const runC = queue.play([{ type: 'browser_tts', text: 'newer' }], { isCurrent: () => true, speak: async () => undefined });
    releaseB();
    expect(await runB).toBe('cancelled');
    expect(spokenB).toEqual(['one']);
    expect(await runC).toBe('completed');
  });
});

describe('ttsCache.ts / playback cost — browser TTS playback never reports a cache hit or makes a request (executed)', () => {
  it('[TC-VOICE-P2D-010] noopTtsCache is an always-miss cache, and playing a full plan through it issues no network request (nothing can record a provider-generation cost)', async () => {
    const { noopTtsCache, buildTtsCacheKey } = loadFrontend('utils/ttsCache.ts', {});
    const key = buildTtsCacheKey({ text: 'Hello', locale: 'en-IN', provider: 'browser_tts', voice: 'auto', rate: 1 });
    noopTtsCache.set(key, { url: 'blob:cached', createdAt: 0 });
    expect(noopTtsCache.get(key)).toBeUndefined();

    const fetch = jest.fn();
    const XMLHttpRequest = jest.fn();
    const sendBeacon = jest.fn();
    const window = { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), fetch, XMLHttpRequest, navigator: { sendBeacon } };
    const { executeAudioPlan } = loadFrontend(
      'hooks/useAudioPlaybackQueue.ts',
      { window, fetch, XMLHttpRequest, navigator: { sendBeacon }, SpeechSynthesisUtterance: FakeUtterance, console: silentConsole },
      { react: reactStub }
    );
    const spoken: string[] = [];
    const outcome = await executeAudioPlan(
      [
        { type: 'dynamic_tts', text: 'Hello' },
        { type: 'pause', durationMs: 1 },
        { type: 'asset', fallbackText: 'Asset fallback' },
        { type: 'browser_tts', text: 'Plain' },
      ],
      { isCurrent: () => true, speak: async (text: string) => void spoken.push(text) }
    );
    expect(outcome).toBe('completed');
    // The always-miss cache means dynamic_tts is spoken (never silently "reused").
    expect(spoken).toEqual(['Hello', 'Asset fallback', 'Plain']);
    expect(fetch).not.toHaveBeenCalled();
    expect(XMLHttpRequest).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();
  });
});

describe('microBehaviorScheduler.ts / reducedMotion.ts — reduced motion suppresses every decorative behaviour (executed)', () => {
  it('[TC-VOICE-P2D-008] with prefersReducedMotion the scheduler never selects a behaviour, even when every other condition would select one', () => {
    const scheduler = loadFrontend('utils/microBehaviorScheduler.ts', { console: silentConsole });
    const state = scheduler.createMicroBehaviorSchedulerState(1);
    const alwaysFirst = { next: () => 0 };
    const eligible = { now: 1_000_000, isEligibleContext: true, isEligibleForDistraction: true };
    // Control: the same tick without reduced motion does select something (the rng forces the first candidate).
    expect(scheduler.selectMicroBehavior(state, { ...eligible, prefersReducedMotion: false }, alwaysFirst).selected).not.toBeNull();
    for (let i = 0; i < 50; i++) {
      const result = scheduler.selectMicroBehavior(state, { ...eligible, now: eligible.now + i * 60_000, prefersReducedMotion: true }, alwaysFirst);
      expect(result.selected).toBeNull();
      expect(result.state).toBe(state);
    }
  });

  it('[TC-VOICE-P2D-009] prefersReducedMotion() reads the media query, and fails open (false) when matchMedia is missing or throws', () => {
    const load = (window: Globals) => loadFrontend('utils/reducedMotion.ts', { window }).prefersReducedMotion;
    const queries: string[] = [];
    expect(load({ matchMedia: (q: string) => (queries.push(q), { matches: true }) })()).toBe(true);
    expect(queries).toEqual(['(prefers-reduced-motion: reduce)']);
    expect(load({ matchMedia: () => ({ matches: false }) })()).toBe(false);
    expect(load({})()).toBe(false);
    expect(
      load({
        matchMedia: () => {
          throw new Error('unsupported query');
        },
      })()
    ).toBe(false);
  });
});
