import { prepareNavigationLayout } from './navigation-layout';
import {
  applyNavigationOpacity, navigationOpacityChangeEvent, navigationOpacityStorageKey,
  readDynamicNavigation, readNavigationEdge, readNavigationOpacity,
} from './navigation-state';
import { preparePageMotion } from './page-motion';
import { prepareStylePriority } from './style-priority';
import {
  applyTheme, componentSurfaceOpacityChangeEvent, componentSurfaceOpacityStorageKey,
  readTheme, refreshComponentSurfaceOpacity, systemTheme, ThemeName,
} from './theme';

declare const COPYLC_THEME_BACKGROUNDS: Record<ThemeName, string>;

const theme = readTheme() ?? systemTheme();
prepareStylePriority();
applyTheme(theme, COPYLC_THEME_BACKGROUNDS[theme]);
preparePageMotion();
document.documentElement.dataset.copylcNavEdge = readNavigationEdge();
document.documentElement.dataset.copylcNavDynamic = String(readDynamicNavigation());
document.documentElement.dataset.copylcNavExpanded = 'false';
applyNavigationOpacity(readNavigationOpacity());
prepareNavigationLayout();
const today = new Date();
const start = new Date(today.getFullYear(), today.getMonth(), 1).getDay();
const count = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
document.documentElement.style.setProperty('--copylc-calendar-rows', String(1 + Math.ceil((start + count) / 7)));
window.addEventListener('storage', (event) => {
  if (event.storageArea !== localStorage || (event.key !== navigationOpacityStorageKey && event.key !== null)) return;
  applyNavigationOpacity(readNavigationOpacity());
  window.dispatchEvent(new Event(navigationOpacityChangeEvent));
});
window.addEventListener('storage', (event) => {
  if (event.storageArea !== localStorage
    || (event.key !== componentSurfaceOpacityStorageKey && event.key !== null)) return;
  refreshComponentSurfaceOpacity();
  window.dispatchEvent(new Event(componentSurfaceOpacityChangeEvent));
});
