/**
 * Layout and accessibility checks shared by every QA Phase 4 spec.
 *
 * expectLayoutSound   no horizontal page overflow, no interactive control pushed outside the
 *                     viewport, no two visible controls overlapping each other.
 * expectAccessible    axe-core WCAG 2.0/2.1/2.2 A+AA rules (contrast, names, labels, landmarks,
 *                     target size, ...). No rule is disabled globally; a page-specific exclusion must
 *                     name a recorded defect.
 * expectFocusVisible  Tab through the page: every focused control is inside the viewport after
 *                     scrolling and draws a visible focus indicator (outline or ring).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo } from '@playwright/test';

export interface LayoutIssue {
  kind: 'page-overflow' | 'control-outside-viewport' | 'controls-overlap' | 'chart-text-overlap';
  detail: string;
}

const CONTROL_SELECTOR =
  'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="link"], [role="checkbox"], [role="switch"], [role="menuitem"], summary';

export async function layoutIssues(page: Page): Promise<LayoutIssue[]> {
  return page.evaluate((selector) => {
    const issues: { kind: 'page-overflow' | 'control-outside-viewport' | 'controls-overlap' | 'chart-text-overlap'; detail: string }[] = [];
    const vw = document.documentElement.clientWidth;
    const describe = (el: Element) => {
      const h = el as HTMLElement;
      const name = (h.getAttribute('aria-label') || h.innerText || h.getAttribute('placeholder') || h.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      return `${el.tagName.toLowerCase()}${h.id ? '#' + h.id : ''}${name ? ` "${name}"` : ''}`;
    };
    // Something inside a horizontally scrollable or clipping container is fine: the container owns it.
    const inScroller = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (['auto', 'scroll', 'hidden', 'clip'].includes(s.overflowX)) return true;
      }
      return false;
    };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01;
    };

    const scrollW = document.documentElement.scrollWidth;
    if (scrollW > vw + 1) {
      const culprits = [...document.querySelectorAll('body *')]
        .filter((el) => visible(el) && el.getBoundingClientRect().right > vw + 1 && !inScroller(el))
        .slice(0, 5)
        .map(describe);
      issues.push({ kind: 'page-overflow', detail: `page is ${scrollW}px wide in a ${vw}px viewport; widest: ${culprits.join(', ')}` });
    }

    const controls = [...document.querySelectorAll(selector)].filter((el) => visible(el) && !(el as HTMLElement).closest('[aria-hidden="true"]'));
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if ((r.right > vw + 1 || r.left < -1) && !inScroller(el)) {
        issues.push({ kind: 'control-outside-viewport', detail: `${describe(el)} spans ${Math.round(r.left)}..${Math.round(r.right)}px of ${vw}px` });
      }
    }

    // Overlap: two controls whose boxes intersect substantially, neither containing the other, and the
    // one underneath is actually covered at its centre (what a user would see / tap).
    const rects = controls.map((el) => ({ el, r: el.getBoundingClientRect() }));
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w <= 2 || h <= 2) continue;
        const smaller = Math.min(a.r.width * a.r.height, b.r.width * b.r.height);
        if ((w * h) / smaller < 0.25) continue;
        // `under` is covered at its centre by `over` itself. A control hidden by an overlay layer (a drawer,
        // dropdown or dialog in a fixed/sticky container that does not hold `under`) is intentional
        // layering, not an overlap defect.
        const coveredBy = (under: { el: Element; r: DOMRect }, over: { el: Element; r: DOMRect }) => {
          const cx = under.r.left + under.r.width / 2;
          const cy = under.r.top + under.r.height / 2;
          if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return false;
          const top = document.elementFromPoint(cx, cy);
          if (!top || !over.el.contains(top)) return false;
          for (let p: Element | null = over.el; p && p !== document.body; p = p.parentElement) {
            const pos = getComputedStyle(p).position;
            if ((pos === 'fixed' || pos === 'sticky' || (pos === 'absolute' && Number(getComputedStyle(p).zIndex) > 0)) && !p.contains(under.el)) return false;
          }
          return true;
        };
        if (coveredBy(a, b) || coveredBy(b, a)) issues.push({ kind: 'controls-overlap', detail: `${describe(a.el)} overlaps ${describe(b.el)}` });
      }
    }

    // Chart text (axis ticks, skill labels, legends drawn in SVG) colliding inside one chart (QA-BL-178).
    // A screenshot diff cannot be relied on for this: muted 11px tick text moving onto a label changes too
    // few pixels, too faintly, to cross the comparison tolerance.
    for (const svg of document.querySelectorAll('svg')) {
      const texts = [...svg.querySelectorAll('text')]
        .filter((t) => (t.textContent || '').trim() && visible(t))
        .map((t) => ({ t, r: t.getBoundingClientRect(), label: (t.textContent || '').trim().slice(0, 30) }));
      for (let i = 0; i < texts.length; i++) {
        for (let j = i + 1; j < texts.length; j++) {
          const a = texts[i];
          const b = texts[j];
          if (a.t.contains(b.t) || b.t.contains(a.t)) continue;
          const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
          const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
          if (w > 1 && h > 1) issues.push({ kind: 'chart-text-overlap', detail: `chart text "${a.label}" overlaps "${b.label}"` });
        }
      }
    }
    return issues;
  }, CONTROL_SELECTOR);
}

export async function expectLayoutSound(page: Page, label = ''): Promise<void> {
  const issues = await layoutIssues(page);
  expect(issues, `layout issues${label ? ` (${label})` : ''}:\n${issues.map((i) => `- ${i.kind}: ${i.detail}`).join('\n')}`).toEqual([]);
}

export interface AxeOptions {
  /** CSS selectors to leave out, each with the recorded defect ID that justifies it (e.g. { selector, defect }). */
  exclude?: Array<{ selector: string; defect: string }>;
}

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export async function axeViolations(page: Page, options: AxeOptions = {}) {
  let builder = new AxeBuilder({ page }).withTags(AXE_TAGS);
  for (const ex of options.exclude ?? []) {
    expect(ex.defect, 'an axe exclusion must name a recorded defect').toMatch(/^QA-BL-\d+$/);
    builder = builder.exclude(ex.selector);
  }
  const result = await builder.analyze();
  return result.violations;
}

export async function expectAccessible(page: Page, testInfo?: TestInfo, options: AxeOptions = {}): Promise<void> {
  const violations = await axeViolations(page, options);
  if (violations.length && testInfo) {
    await testInfo.attach('axe-violations.json', { body: JSON.stringify(violations, null, 2), contentType: 'application/json' });
  }
  const summary = violations
    .map((v) => `- [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length}x) e.g. ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)
    .join('\n');
  expect(violations.length, `axe violations:\n${summary}`).toBe(0);
}

/**
 * Tab through up to `maxTabs` stops. Each focused element must be in the viewport and show a focus
 * indicator: a non-zero outline, or a box-shadow that differs from its unfocused state.
 */
export async function focusIssues(page: Page, maxTabs = 12): Promise<string[]> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  const issues: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const key = `${el.tagName}|${el.id}|${el.getAttribute('aria-label') || ''}|${(el.innerText || '').slice(0, 30)}|${Math.round(r.top + scrollY)}|${Math.round(r.left)}`;
      const outline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
      const focusShadow = s.boxShadow !== 'none';
      // Compare with the unfocused look: a ring that is always present is not a focus indicator.
      el.blur();
      const unfocusedShadow = getComputedStyle(el).boxShadow;
      const unfocusedOutline = getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) > 0;
      el.focus({ preventScroll: true });
      const inView = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && r.width > 0 && r.height > 0;
      const name = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      return { key, name, inView, indicator: (outline && !unfocusedOutline) || (focusShadow && s.boxShadow !== unfocusedShadow) };
    });
    if (!info) continue;
    if (seen.has(info.key)) break;
    seen.add(info.key);
    if (!info.inView) issues.push(`"${info.name}" is focused outside the viewport`);
    if (!info.indicator) issues.push(`"${info.name}" has no visible focus indicator`);
  }
  return issues;
}

export async function expectFocusVisible(page: Page, maxTabs = 12): Promise<void> {
  const issues = await focusIssues(page, maxTabs);
  expect(issues, `focus issues:\n${issues.join('\n')}`).toEqual([]);
}
