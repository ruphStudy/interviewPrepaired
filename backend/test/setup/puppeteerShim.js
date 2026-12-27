/**
 * Jest-only stand-in for `puppeteer` (QA-BL-044, puppeteer 26).
 *
 * puppeteer >= 25 ships as ES modules only. Node loads it for the CommonJS backend through require(esm)
 * (Node >= 20.19 / 22.12), but Jest 29's CommonJS module runtime cannot. No test runs a real browser: every PDF test
 * replaces `puppeteer.launch` with jest.spyOn. This shim gives them the same default-export object to spy on; an
 * un-mocked launch fails loudly instead of trying to start Chromium.
 */
const puppeteer = {
  launch: async () => {
    throw new Error('[QA] Real Chromium is not available under Jest: mock puppeteer.launch with jest.spyOn.');
  },
};

module.exports = { __esModule: true, default: puppeteer, ...puppeteer };
