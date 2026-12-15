import {
  addPage, AutoloadPage, i18n, loadMonaco,
} from '@hydrooj/ui-default';
import { initializeActivity } from './activity';
import { initializeBubbleBackground } from './bubble-background';
import { initializeChoices } from './choices';
import { initializeComponentSettings } from './component-settings';
import { initializeImageBackgroundSettings } from './image-background-settings';
import { initializeLibrary } from './library';
import { initializeCoverEditor } from './library-cover';
import { initializeLibraryHistory } from './library-history';
import { initializeNavigation } from './navigation';
import { initializePageMotion } from './page-motion';
import { initializeProblemLayout } from './problem-layout';
import { initializeScratchpad } from './scratchpad';
import { prepareSidebars } from './sidebars';
import {
  applyTheme, avatarSource, componentSurfaceOpacityStorageKey, currentTheme, isTheme, readTheme,
  refreshComponentSurfaceOpacity, systemTheme, themes, themeStorageKey, watchMonacoTheme,
} from './theme';
import { initializeTooltips } from './tooltips';

function initializeTheme() {
  const root = document.documentElement;
  const toggle = document.querySelector<HTMLButtonElement>('[data-copylc-theme-toggle]');
  let preference = readTheme();
  const apply = (theme: 'light' | 'dark') => {
    applyTheme(theme, themes[theme].colors['--lc-background']);
    if (toggle) {
      toggle.setAttribute('aria-pressed', String(theme === 'dark'));
      toggle.setAttribute('aria-label', i18n(theme === 'dark' ? 'copylc.switchToLight' : 'copylc.switchToDark'));
      toggle.title = toggle.getAttribute('aria-label');
    }
  };
  const select = (theme: 'light' | 'dark') => {
    preference = theme;
    apply(theme);
    try { localStorage.setItem(themeStorageKey, theme); } catch {}
  };
  apply(preference ?? systemTheme());
  window.addEventListener('copylc-theme-select', (event: CustomEvent<unknown>) => {
    if (isTheme(event.detail)) select(event.detail);
  });
  toggle?.addEventListener('click', () => select(root.classList.contains('theme--dark') ? 'light' : 'dark'));
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    if (!link) return;
    const href = link.getAttribute('href');
    const theme = href === root.dataset.copylcLightUrl ? 'light' : href === root.dataset.copylcDarkUrl ? 'dark' : null;
    if (!theme) return;
    event.preventDefault();
    select(theme);
  });
  window.addEventListener('storage', (event) => {
    if (event.storageArea !== localStorage) return;
    if (event.key === componentSurfaceOpacityStorageKey || event.key === null) refreshComponentSurfaceOpacity();
    if (event.key !== themeStorageKey && event.key !== null) return;
    preference = isTheme(event.newValue) ? event.newValue : null;
    apply(preference ?? systemTheme());
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!preference) apply(systemTheme());
  });
}

function initializeCalendar() {
  const grid = document.querySelector<HTMLElement>('[data-copylc-calendar]');
  if (!grid) return;
  const section = grid.closest<HTMLElement>('[data-copylc-motion-layout]');
  if (grid.childElementCount) {
    if (section) section.dataset.copylcMotionLayout = 'ready';
    return;
  }
  const today = new Date();
  const locale = document.documentElement.lang.replace('_', '-');
  const month = document.querySelector<HTMLElement>('[data-copylc-month]');
  if (month) month.textContent = today.toLocaleDateString(locale, { month: 'short', year: 'numeric' });
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const count = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const fragment = document.createDocumentFragment();
  for (let offset = 0; offset < 7; offset++) {
    const weekday = document.createElement('span');
    weekday.className = 'copylc-muted';
    weekday.textContent = new Date(2024, 0, 7 + offset).toLocaleDateString(locale, { weekday: 'narrow' });
    fragment.appendChild(weekday);
  }
  for (let offset = 0; offset < start.getDay(); offset++) fragment.appendChild(document.createElement('span'));
  for (let day = 1; day <= count; day++) {
    const cell = document.createElement('span');
    cell.textContent = String(day);
    if (day === today.getDate()) {
      cell.className = 'copylc-calendar__today';
      cell.setAttribute('aria-current', 'date');
      cell.setAttribute('aria-label', `${i18n('copylc.today')}: ${day}`);
    }
    fragment.appendChild(cell);
  }
  grid.appendChild(fragment);
  if (section) section.dataset.copylcMotionLayout = 'ready';
}

function initializeDropdowns() {
  const dropdowns = [...document.querySelectorAll<HTMLDetailsElement>('.copylc-dropdown')];
  for (const dropdown of dropdowns) {
    dropdown.addEventListener('toggle', () => {
      if (dropdown.open) dropdowns.filter((other) => other !== dropdown).forEach((other) => { other.open = false; });
    });
    dropdown.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dropdown.open = false;
      dropdown.querySelector('summary')?.focus();
    });
  }
  document.addEventListener('click', (event) => {
    dropdowns.forEach((dropdown) => {
      if (!dropdown.contains(event.target as Node)) dropdown.open = false;
    });
  });
}

function initializeAvatars() {
  const selector = '.copylc-profile__avatar, .copylc-dropdown summary img, .copylc-feed-item > img';
  const fallbacks = new Set<HTMLImageElement>();
  const replace = (avatar: HTMLImageElement) => {
    fallbacks.add(avatar);
    avatar.src = avatarSource(currentTheme());
  };
  for (const avatar of document.querySelectorAll<HTMLImageElement>(selector)) {
    avatar.addEventListener('error', () => replace(avatar), { once: true });
    if (avatar.complete && !avatar.naturalWidth) replace(avatar);
  }
  const observer = new MutationObserver(() => fallbacks.forEach(replace));
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mantine-color-scheme'] });
  window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
}

function initializeSearch() {
  const toggle = document.querySelector<HTMLButtonElement>('.omnibar-toggle');
  const utilities = document.querySelector('.copylc-nav__utilities');
  if (toggle && utilities) {
    toggle.type = 'button';
    toggle.setAttribute('aria-label', i18n('Search'));
    toggle.title = i18n('Search');
    if (!toggle.querySelector('.copylc-nav__label')) {
      const label = document.createElement('span');
      label.className = 'copylc-nav__label copylc-nav__utility-label';
      label.textContent = i18n('Search');
      toggle.appendChild(label);
    }
    const slot = utilities.querySelector('[data-copylc-search-slot]');
    if (slot) slot.replaceWith(toggle);
    else utilities.prepend(toggle);
  }
  const dialog = document.querySelector<HTMLElement>('.omnibar');
  const input = dialog?.querySelector<HTMLInputElement>('input');
  input?.setAttribute('aria-label', i18n('Search'));
  if (!dialog || !toggle) return;
  dialog.id = 'copylc-search-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', i18n('Search'));
  toggle.setAttribute('aria-controls', dialog.id);
  const sync = () => {
    const open = getComputedStyle(dialog).display !== 'none';
    toggle.setAttribute('aria-expanded', String(open));
    if (!open && dialog.contains(document.activeElement)) toggle.focus();
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(dialog, { attributes: true, attributeFilter: ['style'] });
  window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      toggle.click();
      toggle.focus();
    } else if (event.key === 'Tab') {
      const controls = [...dialog.querySelectorAll<HTMLElement>('input, a[href], button, [tabindex="0"]')]
        .filter((control) => control.getBoundingClientRect().width > 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  });
}

function initializeHitokoto() {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copylc-hitokoto-copy]')) {
    if (button.dataset.copylcInitialized) continue;
    button.dataset.copylcInitialized = 'true';
    const panel = button.closest<HTMLElement>('[data-copylc-hitokoto]');
    const text = panel?.querySelector<HTMLElement>('[name="hitokoto"]');
    const status = panel?.querySelector<HTMLElement>('[data-copylc-hitokoto-status]');
    let resetTimer: ReturnType<typeof setTimeout> | undefined;
    const setState = (state: 'idle' | 'success' | 'error', key: string) => {
      button.dataset.copylcCopyState = state;
      const message = i18n(key);
      button.setAttribute('aria-label', message);
      button.title = message;
      if (status) status.textContent = message;
    };
    const fallbackCopy = (value: string) => {
      const input = document.createElement('textarea');
      input.value = value;
      input.setAttribute('readonly', '');
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      const copied = document.execCommand('copy');
      input.remove();
      if (!copied) throw new Error('copy failed');
    };
    button.addEventListener('click', async () => {
      const value = text?.textContent?.trim() || '';
      if (!value) {
        setState('error', 'copylc.copyUnavailable');
        return;
      }
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
        else fallbackCopy(value);
        clearTimeout(resetTimer);
        setState('success', 'copylc.copied');
        resetTimer = setTimeout(() => setState('idle', 'copylc.copyHitokoto'), 1600);
      } catch {
        setState('error', 'copylc.copyFailed');
      }
    });
    window.addEventListener('pagehide', () => clearTimeout(resetTimer), { once: true });
  }
}

addPage(new AutoloadPage('copylc-ui', async () => {
  if (!document.documentElement.classList.contains('copylc-ui')) return;
  initializeTheme();
  initializeBubbleBackground();
  initializeComponentSettings();
  initializeImageBackgroundSettings();
  watchMonacoTheme(() => loadMonaco([]));
  initializeCalendar();
  initializeLibrary();
  initializeCoverEditor();
  initializeLibraryHistory();
  initializeDropdowns();
  initializeChoices();
  initializeActivity();
  initializeAvatars();
  initializeSearch();
  initializeHitokoto();
  initializeTooltips();
  initializeNavigation();
  initializeScratchpad();
  initializeProblemLayout();
  initializePageMotion();
  window.addEventListener('pageshow', (event) => { if (event.persisted) window.location.reload(); });
}, prepareSidebars));
