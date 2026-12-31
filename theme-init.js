(function initThemeBeforePaint() {
  try {
    var savedTheme = localStorage.getItem('ca-tracker-theme');
    var savedScheme = localStorage.getItem('ca-tracker-color-scheme');
    var savedMotion = localStorage.getItem('ca-tracker-motion');
    var validThemes = ['obsidian-gold', 'mocha-taupe', 'slate-indigo', 'parchment-light'];
    var theme = validThemes.indexOf(savedTheme) !== -1 ? savedTheme : 'obsidian-gold';
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.motion = savedMotion === 'paused' ? 'paused' : 'active';

    var schemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (schemeMeta) {
      if (savedScheme === 'light' || savedScheme === 'dark') {
        schemeMeta.setAttribute('content', savedScheme);
      } else {
        schemeMeta.setAttribute('content', theme === 'parchment-light' ? 'light' : 'dark');
      }
    }
  } catch (_) {
    document.documentElement.dataset.theme = 'obsidian-gold';
    document.documentElement.dataset.motion = 'active';
  }
})();
