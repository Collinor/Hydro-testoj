export type NavigationEdge = 'top' | 'left' | 'bottom' | 'right';

export const navigationStorageKey = 'copylc-ui/navigation-edge';
export const dynamicNavigationStorageKey = 'copylc-ui/dynamic-navigation';
export const dynamicNavigationChangeEvent = 'copylc:dynamic-navigation-change';
export const navigationOpacityStorageKey = 'copylc-ui/navigation-opacity';
export const navigationOpacityChangeEvent = 'copylc:navigation-opacity-change';

export function readNavigationOpacity(): number {
  try {
    const value = localStorage.getItem(navigationOpacityStorageKey);
    if (value !== null && Number.isFinite(Number(value))) return Math.min(1, Math.max(0, Number(value)));
  } catch {}
  return 1;
}

export function applyNavigationOpacity(value: number) {
  document.documentElement.style.setProperty('--copylc-nav-opacity', String(value));
  document.documentElement.style.setProperty('--copylc-nav-material-opacity', value === 0 ? '0' : '1');
  document.documentElement.style.setProperty('--copylc-nav-backdrop', value === 0 || value === 1 ? 'none'
    : 'blur(var(--copylc-material-blur)) saturate(var(--copylc-material-saturation))');
}

export function selectNavigationOpacity(value: number) {
  const opacity = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
  try { localStorage.setItem(navigationOpacityStorageKey, String(opacity)); } catch {}
  applyNavigationOpacity(opacity);
  window.dispatchEvent(new Event(navigationOpacityChangeEvent));
}

export function readDynamicNavigation(): boolean {
  try { return localStorage.getItem(dynamicNavigationStorageKey) === 'true'; } catch {}
  return false;
}

export function selectDynamicNavigation(enabled: boolean) {
  document.documentElement.dataset.copylcNavDynamic = String(enabled);
  try { localStorage.setItem(dynamicNavigationStorageKey, String(enabled)); } catch {}
  window.dispatchEvent(new Event(dynamicNavigationChangeEvent));
}
export const isNavigationEdge = (value: string | null): value is NavigationEdge => ['top', 'left', 'bottom', 'right'].includes(value);

export function readNavigationEdge(): NavigationEdge {
  try {
    const saved = localStorage.getItem(navigationStorageKey);
    if (isNavigationEdge(saved)) return saved;
  } catch {}
  return 'top';
}
