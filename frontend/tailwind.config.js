/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // Calm Mentor primary teal scale — existing primary-* utility classes
        // across the app keep working unchanged, they just render teal now.
        primary: {
          50: '#F0FDFA',
          100: '#CCFBF1',
          200: '#99F6E4',
          300: '#5EEAD4',
          400: '#2DD4BF',
          500: '#14B8A6',
          600: '#0E6B63',
          700: '#0A4F49',
          800: '#083F3A',
          900: '#062F2C',
        },
        // Calm Mentor surfaces/text/status — additive, namespaced so nothing
        // built-in (gray/slate/emerald/etc, still used by not-yet-migrated
        // pages) is overridden.
        mentor: {
          bg: 'rgb(var(--mentor-bg) / <alpha-value>)',
          card: 'rgb(var(--mentor-card) / <alpha-value>)',
          surface: 'rgb(var(--mentor-surface) / <alpha-value>)',
          soft: 'rgb(var(--mentor-soft) / <alpha-value>)',
          mint: 'rgb(var(--mentor-mint) / <alpha-value>)',
          aqua: 'rgb(var(--mentor-aqua) / <alpha-value>)',
          border: 'rgb(var(--mentor-border) / <alpha-value>)',
          'border-strong': 'rgb(var(--mentor-border-strong) / <alpha-value>)',
          text: 'rgb(var(--mentor-text) / <alpha-value>)',
          'text-secondary': 'rgb(var(--mentor-text-secondary) / <alpha-value>)',
          'text-muted': 'rgb(var(--mentor-text-muted) / <alpha-value>)',
          success: 'rgb(var(--mentor-success) / <alpha-value>)',
          warning: 'rgb(var(--mentor-warning) / <alpha-value>)',
          error: 'rgb(var(--mentor-error) / <alpha-value>)',
          info: 'rgb(var(--mentor-info) / <alpha-value>)',
        },
        // Marigold: encouragement and the single main action on a screen.
        accent: { DEFAULT: '#F2A93B', hover: '#E0962A', soft: '#FDF1DC', ink: '#0F1E2E' },
        // Dark mode palette (Night Room). Key names `violet`/`cyan` are kept so existing
        // `dark:*-future-violet` classes keep working; their values are now teal.
        // Futuristic Premium AI — dark-mode-only palette. Namespaced so it
        // never touches Calm Mentor's light-mode `mentor-*`/`primary-*` tokens;
        // used exclusively behind `dark:` variants.
        future: {
          bg: '#0B1622',
          surface: '#0F1C29',
          card: '#13212F',
          elevated: '#1B2D3E',
          sidebar: '#0F1C29',
          header: '#0F1C29',
          border: '#24384A',
          'border-strong': '#35506A',
          violet: '#4FD1C5',
          'violet-hover': '#7FE0D5',
          cyan: '#8CE8DE',
          'cyan-soft': '#17383F',
          pink: '#EC4899',
          text: '#EEF3F6',
          secondary: '#C3CFD8',
          muted: '#A9B8C4',
          success: '#22C55E',
          warning: '#F59E0B',
          error: '#F87171',
        },
      },
      // Text/tint shades of primary flip in dark mode; solid bg-primary-600 does not.
      textColor: { primary: { 600: 'rgb(var(--primary-text) / <alpha-value>)', 700: 'rgb(var(--primary-text-strong) / <alpha-value>)' } },
      backgroundColor: { primary: { 50: 'rgb(var(--primary-tint) / <alpha-value>)', 100: 'rgb(var(--primary-tint) / <alpha-value>)' } },
      animation: {
        'spin-slow': 'spin 3s linear infinite',
      },
      boxShadow: {
        soft: '0 1px 2px 0 rgba(25, 70, 65, 0.04), 0 1px 3px 0 rgba(25, 70, 65, 0.06)',
        card: '0 4px 18px rgba(25, 70, 65, 0.06)',
        'card-hover': '0 8px 28px rgba(25, 70, 65, 0.10)',
        'future-card': '0 8px 30px rgba(0, 0, 0, 0.35)',
        'future-glow': '0 0 24px rgba(79, 209, 197, 0.14)',
        'future-glow-cyan': '0 0 20px rgba(34, 211, 238, 0.12)',
      },
      fontFamily: {
        sans: ['Plus Jakarta Sans', 'Noto Sans Devanagari', 'Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
    },
  },
  plugins: [],
  darkMode: 'class',
};
