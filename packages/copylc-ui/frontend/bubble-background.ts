import { i18n } from '@hydrooj/ui-default';
import configuration from './bubble-background.json';
import { initializeBubbleRuntime } from './bubble-runtime';
import {
  bubbleStorageKey, effectiveBackgroundSize, multiplierSliderPosition, multiplierSliderValue, normalizeBubblePreferences, readBubblePreferences,
} from './bubble-state';
import { initializeImageBackgroundRuntime } from './image-background-runtime';
import { backgroundChangeEvent, imageBackgroundEnabled } from './image-background-state';
import { currentTheme, themes } from './theme';

export {
  backgroundDiameterRange, bubbleDefaults, bubbleSessionKey, bubbleStorageKey, effectiveBackgroundSize,
  multiplierSliderPosition, multiplierSliderValue, normalizeBubblePreferences, readBubblePreferences, readBubbleSnapshot,
} from './bubble-state';

export function initializeBubbleBackground() {
  const runtime = initializeBubbleRuntime();
  const panel = document.querySelector<HTMLElement>('[data-copylc-bubble-settings]');
  if (!panel || panel.dataset.copylcBubblesReady) return;
  panel.dataset.copylcBubblesReady = 'true';
  const controller = new AbortController();
  const { signal } = controller;
  let preferences = runtime.preferences;
  let pending = 0;
  let persist = false;
  let tickFrame = 0;
  const layoutTicks = () => {
    tickFrame ||= requestAnimationFrame(() => {
      tickFrame = 0;
      panel.querySelectorAll<HTMLElement>('[data-copylc-bubble-ticks]').forEach((track) => {
        const ticks = [...track.querySelectorAll<HTMLElement>('.copylc-bubble-settings__tick')];
        const measured = ticks.map((tick, index) => {
          const label = tick.querySelector<HTMLElement>('span');
          label.style.visibility = '';
          const bounds = label.getBoundingClientRect();
          const value = configuration.multiplierTicks[index];
          return { label, bounds, priority: index === 0 || index === ticks.length - 1 ? 2 : Number(Number.isInteger(value)) };
        }).sort((first, second) => second.priority - first.priority);
        const kept: DOMRect[] = [];
        const gap = Number.parseFloat(getComputedStyle(track).fontSize) / 2;
        for (const item of measured) {
          if (kept.some((bounds) => item.bounds.left < bounds.right + gap && item.bounds.right + gap > bounds.left)) {
            item.label.style.visibility = 'hidden';
          } else kept.push(item.bounds);
        }
      });
    });
  };
  const tickObserver = new ResizeObserver(layoutTicks);
  panel.querySelectorAll('[data-copylc-bubble-ticks]').forEach((track) => tickObserver.observe(track));
  document.fonts.ready.then(() => { if (!signal.aborted) layoutTicks(); });
  document.fonts.addEventListener('loadingdone', layoutTicks, { signal });
  const status = panel.querySelector<HTMLElement>('[data-copylc-bubble-status]');
  const schedule = (save = false) => {
    persist ||= save;
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      if (persist) {
        try {
          localStorage.setItem(bubbleStorageKey, JSON.stringify(preferences));
          if (status) status.textContent = i18n('copylc.saved');
        } catch {
          if (status) status.textContent = i18n('copylc.unsaved');
        }
        persist = false;
      }
      runtime.update(preferences);
    });
  };
  const palette = panel.querySelector<HTMLElement>('[data-copylc-bubble-palette]');
  const controls = panel.querySelector<HTMLFieldSetElement>('[data-copylc-bubble-controls]');
  const enabled = panel.querySelector<HTMLInputElement>('[data-copylc-bubble-enabled]');
  const follow = panel.querySelector<HTMLInputElement>('[data-copylc-bubble-follow]');
  const add = panel.querySelector<HTMLButtonElement>('[data-copylc-bubble-add]');
  const ranges = ['size', 'speed', 'density'] as const;
  const sync = () => {
    enabled.checked = preferences.enabled && !imageBackgroundEnabled();
    controls.disabled = !enabled.checked;
    follow.checked = !preferences.colors.length;
    add.disabled = preferences.colors.length >= configuration.maxColors;
    const ripple = preferences.theme === 'ripples';
    const waves = preferences.theme === 'waves';
    panel.querySelectorAll<HTMLInputElement>('[data-copylc-background-theme]').forEach((input) => {
      input.checked = input.value === preferences.theme;
    });
    panel.querySelector<HTMLElement>('[data-copylc-background-description]').textContent = waves ? i18n('copylc.waveDescription')
      : ripple ? i18n('copylc.rippleDescription') : i18n('copylc.bubbleDescription');
    panel.querySelector<HTMLElement>('#copylc-bubble-size-help').hidden = waves;
    panel.querySelector<HTMLElement>('#copylc-bubble-multiplier-help').textContent = waves ? i18n('copylc.waveMultiplierHelp')
      : i18n('copylc.backgroundMultiplierHelp');
    panel.querySelector<HTMLElement>('#copylc-bubble-size-help').textContent = ripple
      ? i18n('copylc.rippleSizeHelp') : i18n('copylc.bubbleSizeHelp');
    for (const name of ranges) {
      const input = panel.querySelector<HTMLInputElement>(`[data-copylc-bubble-range="${name}"]`);
      if (name === 'size') {
        input.closest('label').hidden = waves;
        input.disabled = waves;
      }
      const rule = name === 'size' ? configuration.size : configuration.multiplierSlider;
      const scale = name === 'size' ? 100 : 1;
      input.min = String(rule.min * scale);
      input.max = String(rule.max * scale);
      input.step = String(rule.step * scale);
      input.value = String(name === 'size' ? preferences.size * scale : multiplierSliderPosition(preferences[name]));
      if (name !== 'size') {
        const ticks = panel.querySelector<HTMLElement>(`[data-copylc-bubble-ticks="${name}"]`);
        if (!ticks.childElementCount) {
          ticks.replaceChildren(...configuration.multiplierTicks.map((value) => {
            const tick = document.createElement('span');
            tick.className = 'copylc-bubble-settings__tick';
            tick.style.left = `${multiplierSliderPosition(value) / configuration.multiplierSlider.max * 100}%`;
            const label = document.createElement('span');
            label.textContent = `${value.toFixed(1)}×`;
            tick.append(label);
            return tick;
          }));
        }
      }
      const requested = Math.round(preferences.size * 1000) / 10;
      const effective = Math.round(effectiveBackgroundSize(preferences) * 1000) / 10;
      const text = name !== 'size' ? `${preferences[name]}×`
        : requested === effective ? `${requested}%` : i18n('copylc.backgroundEffectiveSize', requested, effective);
      input.setAttribute('aria-valuetext', text);
      panel.querySelector<HTMLOutputElement>(`[data-copylc-bubble-output="${name}"]`).value = text;
    }
    if (palette.childElementCount !== preferences.colors.length) {
      palette.replaceChildren(...preferences.colors.map((_color, index) => {
        const row = document.createElement('div');
        row.className = 'copylc-bubble-settings__color';
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'color';
        input.dataset.copylcBubbleColor = String(index);
        label.append(i18n('copylc.bubbleColor', index + 1), input);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'copylc-button';
        remove.dataset.copylcBubbleRemove = String(index);
        remove.textContent = i18n('copylc.bubbleRemoveColor');
        remove.setAttribute('aria-label', i18n('copylc.bubbleRemoveColorLabel', index + 1));
        row.append(label, remove);
        return row;
      }));
    }
    palette.querySelectorAll<HTMLInputElement>('[data-copylc-bubble-color]').forEach((input, index) => {
      input.value = preferences.colors[index];
    });
    layoutTicks();
  };
  const themeAccent = () => themes[currentTheme()].colors['--lc-accent'];
  panel.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLElement) event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, { signal });
  panel.addEventListener('input', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input === enabled) {
      const checked = input.checked;
      if (checked && imageBackgroundEnabled()) initializeImageBackgroundRuntime().disable();
      preferences = { ...preferences, enabled: checked };
    } else if (input.hasAttribute('data-copylc-background-theme')) {
      if (input.value !== 'bubbles' && input.value !== 'ripples' && input.value !== 'waves') return;
      preferences = { ...preferences, theme: input.value };
    } else if (input === follow) preferences = { ...preferences, colors: input.checked ? [] : [themeAccent()] };
    else if (input.hasAttribute('data-copylc-bubble-color')) {
      preferences = { ...preferences, colors: [...preferences.colors] };
      preferences.colors[Number(input.dataset.copylcBubbleColor)] = input.value;
    } else {
      const name = ranges.find((key) => input.dataset.copylcBubbleRange === key);
      if (!name) return;
      preferences = { ...preferences, [name]: name === 'size' ? input.valueAsNumber / 100 : multiplierSliderValue(input.valueAsNumber) };
    }
    preferences = normalizeBubblePreferences(preferences);
    sync();
    schedule(true);
  }, { signal });
  panel.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button') : null;
    if (!target) return;
    preferences = { ...preferences, colors: [...preferences.colors] };
    if (target === add) {
      if (preferences.colors.length < configuration.maxColors) preferences.colors.push(themeAccent());
    } else if (target.hasAttribute('data-copylc-bubble-remove')) {
      preferences.colors.splice(Number(target.dataset.copylcBubbleRemove), 1);
    } else if (target.hasAttribute('data-copylc-bubble-reset')) preferences = normalizeBubblePreferences(null);
    else return;
    sync();
    if (!target.isConnected) add.focus();
    else if (target === add && add.disabled) [...palette.querySelectorAll<HTMLInputElement>('[data-copylc-bubble-color]')].at(-1)?.focus();
    schedule(true);
  }, { signal });
  window.addEventListener('storage', (event) => {
    if (event.key !== bubbleStorageKey && event.key !== null) return;
    preferences = readBubblePreferences();
    sync();
    schedule();
  }, { signal });
  window.addEventListener(backgroundChangeEvent, sync, { signal });
  window.addEventListener('pagehide', () => {
    cancelAnimationFrame(pending);
    cancelAnimationFrame(tickFrame);
    tickObserver.disconnect();
    if (persist) {
      try { localStorage.setItem(bubbleStorageKey, JSON.stringify(preferences)); } catch {}
    }
    controller.abort();
    delete panel.dataset.copylcBubblesReady;
  }, { once: true });
  sync();
}
