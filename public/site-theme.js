// Restore the browser's choice before the first paint.
(function () {
  'use strict';
  const themes = new Map([
    ['jade', '翡翠绿'],
    ['noir', '暗黑'],
    ['burgundy', '暗红金'],
  ]);
  const storageKey = 'river.site-theme.v1';
  const root = document.documentElement;
  let selected = 'jade';
  let buttons = [];
  function apply(value) {
    selected = themes.has(value) ? value : 'jade';
    root.dataset.siteTheme = selected;
    for (const button of buttons) {
      button.setAttribute('aria-pressed', button.dataset.theme === selected);
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && buttons.length) {
      meta.content = getComputedStyle(root).getPropertyValue('--bg').trim();
    }
  }
  try {
    apply(localStorage.getItem(storageKey));
  } catch {
    apply('jade');
  }
  window.addEventListener('storage', event => {
    if (event.key === storageKey || event.key === null) apply(event.newValue);
  });
  document.addEventListener('DOMContentLoaded', () => {
    const trigger = document.querySelector('[data-theme-picker]');
    if (!trigger) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'river-theme-dialog';
    dialog.setAttribute('aria-labelledby', 'siteThemeTitle');
    dialog.innerHTML = `
      <header class="river-theme-heading">
        <h2 id="siteThemeTitle">网页配色</h2>
        <form method="dialog"><button type="submit" class="river-theme-close" aria-label="关闭配色">×</button></form>
      </header>
      <div class="river-theme-choices" role="group" aria-label="可用配色"></div>`;
    const list = dialog.querySelector('.river-theme-choices');
    buttons = [...themes].map(([id, name]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.theme = id;
      const swatch = document.createElement('span');
      swatch.className = 'river-theme-swatch';
      swatch.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = name;
      const check = document.createElement('span');
      check.className = 'river-theme-selected';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      button.append(swatch, label, check);
      button.addEventListener('click', () => {
        apply(id);
        try { localStorage.setItem(storageKey, id); } catch {}
        dialog.close();
      });
      list.append(button);
      return button;
    });
    document.body.append(dialog);
    trigger.addEventListener('click', () => {
      dialog.showModal();
      buttons.find(button => button.dataset.theme === selected).focus();
    });
    trigger.hidden = false;
    apply(selected);
  }, { once: true });
})();
