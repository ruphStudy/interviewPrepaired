// Applies the saved theme to <html> before the app renders, so dark mode does
// not flash light on load. Same storage key as src/store/index.ts (`theme`).
// Kept as a separate file (not inline) so a future Content-Security-Policy
// does not need an inline-script exception.
(function () {
  try {
    if (window.localStorage.getItem('theme') === 'dark') {
      document.documentElement.classList.add('dark');
    }
  } catch (e) {
    /* storage unavailable: default light theme */
  }
})();
