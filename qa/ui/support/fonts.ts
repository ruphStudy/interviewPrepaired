/**
 * Deterministic design fonts (QA Phase 4). index.html loads Plus Jakarta Sans, Noto Sans Devanagari
 * and Inter from Google Fonts. The suite never reaches Google: the stylesheet request is answered with
 * an equivalent @font-face sheet whose files come from pinned @fontsource packages (same font families
 * and weights), so screenshots use the real typography and never depend on the network.
 */
import fs from 'fs';
import path from 'path';
import type { BrowserContext } from '@playwright/test';

const FONTSOURCE = path.resolve(__dirname, '..', 'node_modules', '@fontsource');
const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';
const DEVANAGARI = 'U+0900-097F, U+1CD0-1CF9, U+200C-200D, U+20A8, U+20B9, U+20F0, U+25CC, U+A830-A839, U+A8E0-A8FF, U+11B00-11B09';

interface Face { family: string; pkg: string; file: string; weight: number; range: string }
const faces: Face[] = [
  ...[400, 500, 600, 700, 800].map((w) => ({ family: 'Plus Jakarta Sans', pkg: 'plus-jakarta-sans', file: `plus-jakarta-sans-latin-${w}-normal.woff2`, weight: w, range: LATIN })),
  ...[400, 500, 600, 700, 800].map((w) => ({ family: 'Inter', pkg: 'inter', file: `inter-latin-${w}-normal.woff2`, weight: w, range: LATIN })),
  ...[400, 600, 700].flatMap((w) => [
    { family: 'Noto Sans Devanagari', pkg: 'noto-sans-devanagari', file: `noto-sans-devanagari-devanagari-${w}-normal.woff2`, weight: w, range: DEVANAGARI },
    { family: 'Noto Sans Devanagari', pkg: 'noto-sans-devanagari', file: `noto-sans-devanagari-latin-${w}-normal.woff2`, weight: w, range: LATIN },
  ]),
];

const FONT_ORIGIN = 'https://fonts.gstatic.com/qa-local';
const css = faces
  .map((f) => `@font-face{font-family:'${f.family}';font-style:normal;font-weight:${f.weight};font-display:block;src:url(${FONT_ORIGIN}/${f.pkg}/${f.file}) format('woff2');unicode-range:${f.range};}`)
  .join('\n');

export async function installLocalFonts(context: BrowserContext): Promise<void> {
  await context.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ status: 200, headers: { 'content-type': 'text/css', 'access-control-allow-origin': '*' }, body: css })
  );
  await context.route(`${FONT_ORIGIN}/**`, (route) => {
    const [, pkg, file] = new URL(route.request().url()).pathname.replace('/qa-local', '').split('/');
    const abs = path.join(FONTSOURCE, pkg, 'files', file);
    if (!abs.startsWith(FONTSOURCE) || !fs.existsSync(abs)) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 200, headers: { 'content-type': 'font/woff2', 'access-control-allow-origin': '*' }, body: fs.readFileSync(abs) });
  });
}
