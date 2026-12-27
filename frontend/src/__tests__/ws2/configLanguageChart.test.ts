import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { CHART_THEMES, getChartTheme, useChartTheme } from '../../config/chartTheme';
import { DEFAULT_LANGUAGE_CODE, SUPPORTED_LANGUAGES, getLanguageByCode } from '../../config/languages';
import { useSettingsStore } from '../../store';

describe('interview languages', () => {
  it('[TC-FE-IV-090] supports English, Hindi and Marathi with matching recognition/synthesis locales; unknown codes fall back to English', () => {
    expect(SUPPORTED_LANGUAGES.map((l) => [l.code, l.speechRecognitionLang, l.speechSynthesisLang])).toEqual([
      ['en-IN', 'en-IN', 'en-IN'],
      ['hi-IN', 'hi-IN', 'hi-IN'],
      ['mr-IN', 'mr-IN', 'mr-IN'],
    ]);
    expect(DEFAULT_LANGUAGE_CODE).toBe('en-IN');
    expect(getLanguageByCode('mr-IN').nativeLabel).toBe('मराठी');
    for (const bad of [undefined, null, '', 'fr-FR']) expect(getLanguageByCode(bad).code).toBe('en-IN');
  });
});

describe('chart theme (M19)', () => {
  it('[TC-FE-IV-091] light and dark palettes are complete and distinct; an unknown theme falls back to light', () => {
    for (const theme of [CHART_THEMES.light, CHART_THEMES.dark]) {
      expect(theme.series.length).toBeGreaterThanOrEqual(5);
      expect(theme.readiness).toHaveLength(5);
      for (const colour of [theme.grid, theme.axis, theme.primary, ...theme.series, ...theme.readiness]) expect(colour).toMatch(/^#[0-9A-F]{6}$/i);
    }
    expect(CHART_THEMES.dark.primary).not.toBe(CHART_THEMES.light.primary);
    expect(CHART_THEMES.dark.tooltip.backgroundColor).not.toBe(CHART_THEMES.light.tooltip.backgroundColor);
    expect(getChartTheme('dark')).toBe(CHART_THEMES.dark);
    expect(getChartTheme('sepia' as 'light')).toBe(CHART_THEMES.light);
  });

  it('[TC-FE-IV-092] useChartTheme follows the saved theme and updates charts when the user toggles it', () => {
    const initial = useSettingsStore.getState().theme;
    const { result } = renderHook(() => useChartTheme());
    expect(result.current).toBe(getChartTheme(initial));
    act(() => useSettingsStore.getState().toggleTheme());
    expect(result.current).toBe(getChartTheme(initial === 'light' ? 'dark' : 'light'));
    act(() => useSettingsStore.getState().toggleTheme());
    expect(result.current).toBe(getChartTheme(initial));
  });
});
