/**
 * Global setup for frontend tests (QA Phase 3): jest-dom matchers, browser
 * APIs jsdom lacks, the MSW fake backend lifecycle and clean storage per test.
 */
import '@testing-library/jest-dom/vitest';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { cleanup, configure } from '@testing-library/react';
import { installCatchAll, resetUnhandledApiCalls, server } from './server';

// The full suite runs 4 forks in parallel; a cold first render of a lazily
// imported page can exceed Testing Library's 1 s default for findBy*/waitFor.
// A longer ceiling only affects how long a wait may take, never what is asserted.
configure({ asyncUtilTimeout: 5000 });

// jsdom has no matchMedia; components (theme, reduced motion) read it.
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}
// jsdom does not implement media playback or scrolling.
Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: () => Promise.resolve() });
Object.defineProperty(HTMLMediaElement.prototype, 'pause', { configurable: true, value: () => undefined });
Object.defineProperty(HTMLMediaElement.prototype, 'load', { configurable: true, value: () => undefined });
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
if (!window.scrollTo) window.scrollTo = () => undefined;
if (!('ResizeObserver' in window)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: ResizeObserverStub });
}
if (!URL.createObjectURL) Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:qa-test' });
if (!URL.revokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined });
// jsdom's Blob/File have no arrayBuffer(), text() or stream() (every browser
// does). undici, which builds the Request MSW hands to a handler, reads each
// FormData file part through stream(), so without it a multipart/form-data
// body never completes and a handler awaiting request.formData() hangs.
if (typeof Blob !== 'undefined') {
  const readBlob = (blob: Blob) =>
    new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
  if (!Blob.prototype.arrayBuffer) {
    Object.defineProperty(Blob.prototype, 'arrayBuffer', { configurable: true, value(this: Blob) { return readBlob(this); } });
  }
  if (!Blob.prototype.text) {
    Object.defineProperty(Blob.prototype, 'text', {
      configurable: true,
      async value(this: Blob) { return new TextDecoder().decode(await readBlob(this)); },
    });
  }
  if (!Blob.prototype.stream) {
    Object.defineProperty(Blob.prototype, 'stream', {
      configurable: true,
      value(this: Blob) {
        return new ReadableStream<Uint8Array>({
          start: async (controller) => {
            controller.enqueue(new Uint8Array(await readBlob(this)));
            controller.close();
          },
        });
      },
    });
  }
}
// A file part that an MSW handler reads with request.formData() is parsed by
// undici, so it is a File from Node's realm rather than jsdom's and
// `instanceof File` is false, although a browser returns a File of its own
// realm. Recognise any object tagged [object File] as a File; name, type and
// content still come from the parsed part.
if (typeof File !== 'undefined') {
  const ownInstanceOf = Function.prototype[Symbol.hasInstance];
  Object.defineProperty(File, Symbol.hasInstance, {
    configurable: true,
    value(this: typeof File, value: unknown) {
      return ownInstanceOf.call(this, value) || Object.prototype.toString.call(value) === '[object File]';
    },
  });
}

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});
beforeEach(() => {
  installCatchAll();
  resetUnhandledApiCalls();
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.classList.remove('dark');
  window.history.replaceState({}, '', '/');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
afterAll(() => {
  server.close();
});
