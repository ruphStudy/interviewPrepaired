import type { CSSProperties } from 'react';
import { useSettingsStore } from '../store';

/**
 * Chart colours (UI-3). Recharts takes literal colours rather than CSS
 * classes, so the light and dark sets live here and follow the saved theme
 * from the settings store. Values come from the Calm Confidence palette.
 */
export interface ChartTheme {
  grid: string;
  axis: string;
  axisMuted: string;
  primary: string;
  primaryFill: string;
  /** Related tones for multi-series charts (dimension bars), most important first. */
  series: string[];
  /** Ordinal readiness scale (UI-5), lowest level first: needs foundation, developing, interview ready, strong, excellent. */
  readiness: [string, string, string, string, string];
  tooltip: CSSProperties;
  tooltipLabel: CSSProperties;
  legend: CSSProperties;
}

const LIGHT: ChartTheme = {
  grid: '#DCE5E2',
  axis: '#4A5B6B',
  axisMuted: '#5A6B74',
  primary: '#0E6B63',
  primaryFill: '#0E6B63',
  series: ['#0E6B63', '#F2A93B', '#4FA39A', '#0A4F49', '#93C9C1', '#B9771A', '#2E8B82'],
  readiness: ['#C2410C', '#F2A93B', '#93C9C1', '#2E8B82', '#0A4F49'],
  tooltip: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #DCE5E2',
    borderRadius: 10,
    fontSize: 12,
    color: '#0F1E2E',
    boxShadow: '0 4px 18px rgba(15, 30, 46, 0.08)',
  },
  tooltipLabel: { color: '#0F1E2E', fontWeight: 600 },
  legend: { color: '#4A5B6B', fontSize: 12 },
};

const DARK: ChartTheme = {
  grid: '#24384A',
  axis: '#C3CFD8',
  axisMuted: '#A9B8C4',
  primary: '#4FD1C5',
  primaryFill: '#4FD1C5',
  series: ['#4FD1C5', '#F2A93B', '#8CE8DE', '#2BA89C', '#C3CFD8', '#F7C877', '#17383F'],
  readiness: ['#F08A5D', '#F2A93B', '#B7F0E9', '#4FD1C5', '#1F9E92'],
  tooltip: {
    backgroundColor: '#1B2D3E',
    border: '1px solid #24384A',
    borderRadius: 10,
    fontSize: 12,
    color: '#EEF3F6',
    boxShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
  },
  tooltipLabel: { color: '#EEF3F6', fontWeight: 600 },
  legend: { color: '#C3CFD8', fontSize: 12 },
};

export const CHART_THEMES: Record<'light' | 'dark', ChartTheme> = { light: LIGHT, dark: DARK };

export function getChartTheme(theme: 'light' | 'dark'): ChartTheme {
  return CHART_THEMES[theme] ?? LIGHT;
}

/** The chart colour set for the user's current theme; re-renders charts when the theme is toggled. */
export function useChartTheme(): ChartTheme {
  const theme = useSettingsStore((state) => state.theme);
  return getChartTheme(theme);
}
