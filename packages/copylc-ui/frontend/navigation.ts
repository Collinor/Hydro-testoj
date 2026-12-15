import { i18n } from '@hydrooj/ui-default';
import { createNavigationRefraction } from './navigation-glass';
import { fitNavigationLinks } from './navigation-layout';
import {
  dynamicNavigationChangeEvent, dynamicNavigationStorageKey, isNavigationEdge, type NavigationEdge,
  navigationOpacityChangeEvent, navigationOpacityStorageKey, navigationStorageKey, readDynamicNavigation, readNavigationEdge,
} from './navigation-state';
import { navigationTooltipAnchor, tooltipDelay } from './tooltips';

export function initializeNavigation() {
  const root = document.documentElement;
  const header = document.querySelector<HTMLElement>('[data-copylc-navigation]');
  const handle = header?.querySelector<HTMLButtonElement>('[data-copylc-nav-drag]');
  const expand = header?.querySelector<HTMLButtonElement>('[data-copylc-nav-expand]');
  const items = header?.querySelector<HTMLElement>('.copylc-nav__items');
  const preview = document.querySelector<HTMLElement>('[data-copylc-nav-preview]');
  const position = document.querySelector<HTMLElement>('#copylc-navigation-position');
  const status = document.querySelector<HTMLElement>('[data-copylc-nav-status]');
  if (!header || !handle || !expand || !items || !preview || !position) return;
  let edge = readNavigationEdge();
  const dynamic = () => root.dataset.copylcNavDynamic === 'true';
  const controller = new AbortController();
  const { signal } = controller;
  const glass = createNavigationRefraction(header);
  const title = header.querySelector<HTMLElement>('.copylc-brand span');
  const links = header.querySelector<HTMLElement>('.copylc-nav__links');
  let expanded = false;
  let frame = 0;
  let suppressClick = false;
  let drag: { pointer: number, x: number, y: number, dx: number, dy: number, scale: number, moved: boolean, edge: NavigationEdge } | null = null;
  const labels = {
    top: i18n('copylc.dockTop'), left: i18n('copylc.dockLeft'), bottom: i18n('copylc.dockBottom'), right: i18n('copylc.dockRight'),
  };
  const vertical = () => edge === 'left' || edge === 'right';
  const tooltip = document.createElement('div');
  tooltip.className = 'copylc-nav-tooltip';
  tooltip.id = 'copylc-navigation-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.setAttribute('popover', 'manual');
  document.body.appendChild(tooltip);
  let tooltipAnchor: HTMLElement | null = null;
  let tooltipTimer = 0;
  const hideTooltip = () => {
    window.clearTimeout(tooltipTimer);
    tooltip.hidePopover();
    if (tooltipAnchor) {
      const descriptions = (tooltipAnchor.getAttribute('aria-describedby') || '').split(' ').filter((id) => id && id !== tooltip.id);
      if (descriptions.length) tooltipAnchor.setAttribute('aria-describedby', descriptions.join(' '));
      else tooltipAnchor.removeAttribute('aria-describedby');
      tooltipAnchor = null;
    }
  };
  const closeMenus = () => header.querySelectorAll<HTMLDetailsElement>('details[open]').forEach((menu) => { menu.open = false; });
  const placeFloating = (floating: HTMLElement, anchor: HTMLElement) => {
    const bounds = anchor.getBoundingClientRect();
    const margin = 8;
    const scale = floating.getBoundingClientRect().width / Number.parseFloat(getComputedStyle(floating).width) || 1;
    if (floating === tooltip) floating.style.width = 'max-content';
    const preferredWidth = floating === tooltip ? floating.getBoundingClientRect().width : 260 * scale;
    const width = floating === tooltip ? preferredWidth : Math.min(preferredWidth, window.innerWidth - margin * 2);
    floating.style.position = 'fixed';
    floating.style.margin = '0';
    floating.style.width = `${width / scale}px`;
    floating.style.maxHeight = floating === tooltip ? 'none' : `${(window.innerHeight - margin * 2) / scale}px`;
    floating.style.right = 'auto';
    floating.style.bottom = 'auto';
    const height = floating.getBoundingClientRect().height;
    let left = bounds.right - width;
    let top = edge === 'bottom' ? bounds.top - height - margin : bounds.bottom + margin;
    if (vertical()) {
      left = edge === 'left' ? bounds.right + margin : bounds.left - width - margin;
      top = bounds.top;
    }
    if (floating === tooltip) {
      const icon = anchor.querySelector('svg, .icon')?.getBoundingClientRect() || bounds;
      if (vertical()) top = icon.top + (icon.height - height) / 2;
      else left = icon.left + (icon.width - width) / 2;
      floating.style.left = `${left / scale}px`;
      floating.style.top = `${top / scale}px`;
      return;
    }
    floating.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin)) / scale}px`;
    floating.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin)) / scale}px`;
  };
  const layout = () => {
    frame = 0;
    glass.update();
    fitNavigationLinks(header);
    title?.toggleAttribute('data-copylc-clipped', title.scrollWidth > title.clientWidth);
    const bounds = header.getBoundingClientRect();
    const scale = bounds.width / header.offsetWidth || 1;
    root.style.setProperty('--copylc-nav-height', `${bounds.height / scale + (dynamic() ? 24 : 0)}px`);
    root.style.setProperty('--copylc-nav-card-width', `${Math.max(56, Math.min(224, window.innerWidth / scale - 40))}px`);
    for (const dropdown of header.querySelectorAll<HTMLDetailsElement>('details[open]')) {
      const menu = dropdown.querySelector<HTMLElement>('.copylc-dropdown__menu');
      const summary = dropdown.querySelector('summary');
      if (dynamic() && menu && !menu.hasAttribute('popover')) menu.setAttribute('popover', 'manual');
      if (dynamic() && menu && !menu.matches(':popover-open')) menu.showPopover();
      if (menu && summary) placeFloating(menu, summary);
    }
    if (position.matches(':popover-open')) placeFloating(position, handle);
    if (tooltipAnchor) {
      if (!dynamic() && !links.hasAttribute('data-copylc-nav-icons')) hideTooltip();
      else if (tooltip.matches(':popover-open')) placeFloating(tooltip, tooltipAnchor);
    }
  };
  const schedule = () => { frame ||= requestAnimationFrame(layout); };
  const setExpanded = (value: boolean) => {
    expanded = value;
    root.dataset.copylcNavExpanded = String(value);
    expand.setAttribute('aria-expanded', String(value));
    expand.setAttribute('aria-label', i18n(value ? 'copylc.collapseNavigation' : 'copylc.expandNavigation'));
    expand.title = expand.getAttribute('aria-label');
    schedule();
  };
  const dock = (next: NavigationEdge, save = false) => {
    hideTooltip();
    edge = next;
    root.dataset.copylcNavEdge = next;
    setExpanded(false);
    closeMenus();
    items.scrollTo(0, 0);
    for (const button of position.querySelectorAll<HTMLButtonElement>('[data-copylc-nav-edge]')) {
      button.setAttribute('aria-pressed', String(button.dataset.copylcNavEdge === edge));
    }
    if (save) {
      try { localStorage.setItem(navigationStorageKey, edge); } catch {}
      if (status) status.textContent = labels[edge];
    }
    schedule();
  };
  dock(edge);
  const refreshDynamic = () => {
    hideTooltip();
    closeMenus();
    setExpanded(false);
    for (const menu of header.querySelectorAll<HTMLElement>('.copylc-dropdown__menu[popover]')) {
      menu.hidePopover();
      if (!dynamic()) menu.removeAttribute('popover');
    }
    schedule();
  };
  window.addEventListener(dynamicNavigationChangeEvent, refreshDynamic, { signal });
  window.addEventListener(navigationOpacityChangeEvent, schedule, { signal });
  const showTooltip = (event: Event) => {
    if (drag || !(event.target instanceof Element)) return;
    if (event instanceof PointerEvent && event.pointerType === 'touch') return;
    const keyboard = event.type === 'focusin';
    const anchor = navigationTooltipAnchor(event.target);
    if (!anchor) return;
    if (tooltipAnchor === anchor) return;
    hideTooltip();
    tooltipAnchor = anchor;
    const open = () => {
      if (navigationTooltipAnchor(anchor) !== anchor || !anchor.checkVisibility({ visibilityProperty: true })) return;
      tooltip.textContent = anchor.getAttribute('aria-label');
      anchor.setAttribute('aria-describedby', [anchor.getAttribute('aria-describedby'), tooltip.id].filter(Boolean).join(' '));
      tooltip.showPopover();
      placeFloating(tooltip, anchor);
    };
    if (keyboard) open();
    else tooltipTimer = window.setTimeout(open, tooltipDelay);
  };
  header.addEventListener('pointerover', showTooltip, { signal });
  header.addEventListener('focusin', showTooltip, { signal });
  header.addEventListener('pointerout', (event) => {
    if (tooltipAnchor && !tooltipAnchor.contains(event.relatedTarget as Node)) hideTooltip();
  }, { signal });
  header.addEventListener('focusout', hideTooltip, { signal });
  header.addEventListener('pointerdown', hideTooltip, { signal });
  const nearest = (x: number, y: number): NavigationEdge => {
    const distances: [NavigationEdge, number][] = [['top', y], ['left', x], ['bottom', window.innerHeight - y], ['right', window.innerWidth - x]];
    return distances.reduce((closest, current) => current[1] < closest[1] ? current : closest)[0];
  };
  const stopDrag = (commit: boolean) => {
    if (!drag) return;
    const finished = drag;
    drag = null;
    if (handle.hasPointerCapture(finished.pointer)) handle.releasePointerCapture(finished.pointer);
    header.style.removeProperty('transform');
    root.removeAttribute('data-copylc-nav-dragging');
    preview.hidden = true;
    if (finished.moved) {
      suppressClick = true;
      if (commit) dock(finished.edge, true);
    }
  };
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    const scale = header.getBoundingClientRect().width / header.offsetWidth || 1;
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0, scale, moved: false, edge };
    suppressClick = false;
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    drag.dx = event.clientX - drag.x;
    drag.dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(drag.dx, drag.dy) < 8) return;
    if (!drag.moved) {
      closeMenus();
      position.hidePopover();
      root.dataset.copylcNavDragging = 'true';
      drag.moved = true;
    }
    drag.edge = nearest(event.clientX, event.clientY);
    header.style.transform = `translate(${drag.dx / drag.scale}px, ${drag.dy / drag.scale}px)`;
    preview.dataset.edge = drag.edge;
    preview.hidden = false;
  });
  handle.addEventListener('pointerup', () => stopDrag(true));
  handle.addEventListener('pointercancel', () => stopDrag(false));
  handle.addEventListener('lostpointercapture', () => stopDrag(false));
  handle.addEventListener('click', (event) => {
    if (!suppressClick) return;
    event.preventDefault();
    suppressClick = false;
  });
  handle.addEventListener('keydown', (event) => {
    const edges: Record<string, NavigationEdge> = { ArrowUp: 'top', ArrowLeft: 'left', ArrowDown: 'bottom', ArrowRight: 'right' };
    if (edges[event.key]) {
      event.preventDefault();
      stopDrag(false);
      position.hidePopover();
      dock(edges[event.key], true);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    hideTooltip();
    if (drag) {
      event.preventDefault();
      stopDrag(false);
    } else if (vertical() && expanded && !header.querySelector('details[open]') && !position.matches(':popover-open')) {
      setExpanded(false);
      expand.focus();
    }
  });
  expand.addEventListener('click', () => setExpanded(!expanded));
  position.addEventListener('toggle', () => {
    handle.setAttribute('aria-expanded', String(position.matches(':popover-open')));
    if (position.matches(':popover-open')) schedule();
  });
  for (const button of position.querySelectorAll<HTMLButtonElement>('[data-copylc-nav-edge]')) {
    button.addEventListener('click', () => {
      const next = button.dataset.copylcNavEdge;
      if (!isNavigationEdge(next)) return;
      dock(next, true);
      position.hidePopover();
      handle.focus();
    });
  }
  for (const dropdown of header.querySelectorAll('details')) {
    dropdown.addEventListener('toggle', () => {
      if (!dropdown.open) dropdown.querySelector<HTMLElement>('[popover]')?.hidePopover();
      schedule();
    });
  }
  const resize = new ResizeObserver(schedule);
  resize.observe(header);
  if (title) resize.observe(title);
  resize.observe(links);
  for (const dropdown of header.querySelectorAll('details')) {
    const menu = dropdown.querySelector<HTMLElement>('.copylc-dropdown__menu');
    const summary = dropdown.querySelector('summary');
    if (menu) resize.observe(menu);
    if (summary) resize.observe(summary);
  }
  void document.fonts.ready.then(schedule);
  layout();
  window.dispatchEvent(new Event('copylc-navigation-initialized'));
  items.addEventListener('scroll', schedule, { passive: true });
  header.addEventListener('scroll', schedule, { passive: true, capture: true, signal });
  window.addEventListener('resize', schedule);
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('storage', (event) => {
    if (event.key === navigationOpacityStorageKey || event.key === null) schedule();
    if (event.key === navigationStorageKey || event.key === null) dock(isNavigationEdge(event.newValue) ? event.newValue : 'top');
    if (event.key === dynamicNavigationStorageKey || event.key === null) {
      root.dataset.copylcNavDynamic = String(readDynamicNavigation());
      refreshDynamic();
    }
  });
  window.addEventListener('pagehide', () => {
    stopDrag(false);
    controller.abort();
    hideTooltip();
    tooltip.remove();
    glass.dispose();
    resize.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', schedule);
    window.removeEventListener('scroll', schedule);
  }, { once: true });
}
