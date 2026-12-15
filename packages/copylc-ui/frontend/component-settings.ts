import { i18n } from '@hydrooj/ui-default';
import {
  applyNavigationOpacity, dynamicNavigationChangeEvent, dynamicNavigationStorageKey, navigationOpacityChangeEvent,
  navigationOpacityStorageKey, readDynamicNavigation, readNavigationOpacity, selectDynamicNavigation, selectNavigationOpacity,
} from './navigation-state';
import { pageTransitionStorageKey, readPageTransition } from './page-transition';
import {
  componentSurfaceOpacity, componentSurfaceOpacityChangeEvent, componentSurfaceOpacityStorageKey,
  refreshComponentSurfaceOpacity, selectComponentSurfaceOpacity,
} from './theme';

export function initializeComponentSettings() {
  const panel = document.querySelector<HTMLElement>('[data-copylc-component-settings]');
  if (!panel || panel.dataset.copylcComponentReady) return;
  panel.dataset.copylcComponentReady = 'true';
  const input = panel.querySelector<HTMLInputElement>('[data-copylc-component-opacity]');
  const output = panel.querySelector<HTMLOutputElement>('[data-copylc-component-opacity-output]');
  if (!input || !output) return;
  const controller = new AbortController();
  const { signal } = controller;
  const pageTransition = panel.querySelector<HTMLInputElement>('[data-copylc-page-transition]');
  const syncPageTransition = () => {
    if (pageTransition) pageTransition.checked = readPageTransition();
  };
  pageTransition?.addEventListener('change', () => {
    try {
      localStorage.setItem(pageTransitionStorageKey, String(pageTransition.checked));
    } catch { syncPageTransition(); }
  }, { signal });
  syncPageTransition();
  const navigation = [...panel.querySelectorAll<HTMLInputElement>('[data-copylc-dynamic-navigation]')];
  const navigationOpacity = panel.querySelector<HTMLInputElement>('[data-copylc-navigation-opacity]');
  const navigationOutput = panel.querySelector<HTMLOutputElement>('[data-copylc-navigation-opacity-output]');
  const syncNavigationOpacity = () => {
    if (!navigationOpacity || !navigationOutput) return;
    const value = Math.round(Number(document.documentElement.style.getPropertyValue('--copylc-nav-opacity')) * 100);
    navigationOpacity.value = String(value);
    navigationOpacity.disabled = document.documentElement.dataset.copylcNavDynamic !== 'true';
    navigationOutput.textContent = `${value}%`;
    navigationOutput.setAttribute('aria-live', 'polite');
  };
  navigationOpacity?.addEventListener('input', () => {
    selectNavigationOpacity(navigationOpacity.valueAsNumber / 100);
    if (navigationOutput) navigationOutput.textContent = `${navigationOpacity.value}%`;
  }, { signal });
  window.addEventListener(navigationOpacityChangeEvent, syncNavigationOpacity, { signal });
  const syncNavigation = () => {
    for (const option of navigation) option.checked = option.value === document.documentElement.dataset.copylcNavDynamic;
    syncNavigationOpacity();
  };
  for (const option of navigation) {
    option.addEventListener('change', () => {
      if (option.checked) selectDynamicNavigation(option.value === 'true');
    }, { signal });
  }
  window.addEventListener(dynamicNavigationChangeEvent, syncNavigation, { signal });
  if (!document.documentElement.hasAttribute('data-copylc-nav-dynamic')) {
    document.documentElement.dataset.copylcNavDynamic = String(readDynamicNavigation());
  }
  applyNavigationOpacity(readNavigationOpacity());
  syncNavigation();
  const sync = () => {
    input.valueAsNumber = componentSurfaceOpacity() * 100;
    const display = `${Math.round(input.valueAsNumber)}%`;
    output.textContent = display;
    input.setAttribute('aria-valuetext', display);
    output.setAttribute('aria-live', 'polite');
  };
  const update = () => {
    selectComponentSurfaceOpacity(input.valueAsNumber / 100);
  };
  input.addEventListener('input', update, { signal });
  input.addEventListener('keydown', (event) => {
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if (!horizontal && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const increasing = event.key === 'ArrowUp' || event.key === 'ArrowRight';
    const direction = horizontal && getComputedStyle(input).direction === 'rtl' ? -1 : 1;
    input.valueAsNumber += increasing ? direction : -direction;
    update();
  }, { signal });
  window.addEventListener(componentSurfaceOpacityChangeEvent, sync, { signal });
  window.addEventListener('storage', (event) => {
    if (event.storageArea === localStorage && (event.key === pageTransitionStorageKey || event.key === null)) syncPageTransition();
    if (event.key === navigationOpacityStorageKey || event.key === null) {
      applyNavigationOpacity(readNavigationOpacity());
      syncNavigationOpacity();
    }
    if (event.key === dynamicNavigationStorageKey || event.key === null) {
      document.documentElement.dataset.copylcNavDynamic = String(readDynamicNavigation());
      syncNavigation();
    }
    if (event.storageArea === localStorage && (event.key === componentSurfaceOpacityStorageKey || event.key === null)) {
      refreshComponentSurfaceOpacity();
      sync();
    }
  }, { signal });
  panel.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLElement) event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, { signal });
  window.addEventListener('pagehide', () => controller.abort(), { once: true });
  output.setAttribute('aria-label', i18n('copylc.componentBackgroundOpacity'));
  sync();
}
