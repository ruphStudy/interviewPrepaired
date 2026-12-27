/**
 * Screen-specific assertions for the institute and trainer readiness screens (workstream D).
 *
 * QA-BL-250 regression: the shared ReadinessSummary "Readiness distribution" legend once squeezed five
 * columns into the 768 px content area, so each level's label ran into the neighbouring count. The layout
 * checks only compare interactive controls, so this text overlap needs its own geometry check:
 * no two legend items intersect, and inside each item the label and the count do not intersect.
 */
import { expect, type Page } from '@playwright/test';

export async function expectReadinessLegendClear(page: Page): Promise<void> {
  const legend = page.locator('main').getByRole('heading', { name: 'Readiness distribution' }).locator('xpath=..').locator('ul').first();
  await expect(legend).toBeVisible();
  const problems = await legend.evaluate((ul) => {
    type Box = { left: number; right: number; top: number; bottom: number };
    const box = (el: Element): Box => el.getBoundingClientRect();
    const hit = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const text = (el: Element) => (el.textContent || '').trim();
    const out: string[] = [];
    const items = [...ul.querySelectorAll(':scope > li')];
    if (items.length !== 5) out.push(`expected 5 legend items, found ${items.length}`);
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        if (hit(box(items[i]), box(items[j]))) out.push(`legend items "${text(items[i])}" and "${text(items[j])}" overlap`);
      }
      const spans = [...items[i].querySelectorAll(':scope > span')].filter((s) => !s.getAttribute('aria-hidden'));
      const [label, count] = spans;
      if (!label || !count) {
        out.push(`legend item "${text(items[i])}" has no label and count`);
        continue;
      }
      if (hit(box(label), box(count))) out.push(`label "${text(label)}" overlaps its count "${text(count)}"`);
      // Text must stay inside its own item (a label that overflows its grid cell draws over the next one).
      const li = box(items[i]);
      for (const s of [label, count]) {
        const b = box(s);
        if (b.left < li.left - 0.5 || b.right > li.right + 0.5) out.push(`"${text(s)}" spills outside its legend item`);
      }
    }
    return out;
  });
  expect(problems, `readiness legend (QA-BL-250):\n${problems.join('\n')}`).toEqual([]);
}
