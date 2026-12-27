/** QA-BL-078 — user search text is matched literally. */
import { escapeRegExp } from '../escapeRegExp';

describe('escapeRegExp (QA-BL-078)', () => {
  it('[TC-ADM-USR-030] every metacharacter is escaped, so "C++", "(" and catastrophic patterns compile and match literally', () => {
    for (const text of ['C++', '(', '[a-z', 'a.b', '^$|?*+{}\\', '(a+)+$']) {
      const re = new RegExp(escapeRegExp(text), 'i');
      expect(re.test(`x ${text} y`)).toBe(true);
    }
    expect(new RegExp(escapeRegExp('a.b'), 'i').test('axb')).toBe(false);
  });
});
