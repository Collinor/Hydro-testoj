export const tooltipDelay = 500;

export function navigationTooltipAnchor(target: Element) {
  const anchor = target.closest<HTMLElement>('a[aria-label], button[aria-label], summary[aria-label]');
  const header = anchor?.closest('[data-copylc-navigation]');
  if (!header || anchor.closest('.copylc-user-menu, [data-copylc-nav-expand]')) return null;
  if (document.documentElement.dataset.copylcNavDynamic === 'true'
    || (anchor.hasAttribute('data-copylc-nav-primary') && anchor.closest('[data-copylc-nav-icons]'))) return anchor;
  return null;
}

export function initializeTooltips() {
  const tooltip = document.createElement('div');
  tooltip.className = 'copylc-tooltip';
  tooltip.id = 'copylc-tooltip';
  tooltip.popover = 'manual';
  tooltip.setAttribute('role', 'tooltip');
  document.body.append(tooltip);
  const controller = new AbortController();
  const { signal } = controller;
  const titles = new WeakMap<Element, string>();
  let anchor: Element | null = null;
  let timer = 0;
  let describedBy = '';
  const hide = () => {
    window.clearTimeout(timer);
    if (anchor && tooltip.matches(':popover-open')) {
      if (describedBy) anchor.setAttribute('aria-describedby', describedBy);
      else anchor.removeAttribute('aria-describedby');
    }
    tooltip.hidePopover();
    anchor = null;
  };
  const show = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    if (event instanceof PointerEvent && event.pointerType === 'touch') return;
    const keyboard = event.type === 'focusin';
    if (keyboard && !event.target.matches(':focus-visible')) return;
    const navigation = navigationTooltipAnchor(event.target);
    let target: Element | null = null;
    for (let element: Element | null = event.target; element && element !== document.body; element = element.parentElement) {
      const title = element.getAttribute('title');
      if (title !== null) {
        titles.set(element, title);
        element.removeAttribute('title');
      }
      if (!target && (titles.get(element) || element.getAttribute('data-tooltip')
        || element.getAttribute('data-copylc-editor-hint'))) target = element;
    }
    if (navigation) return;
    if (!target || target === anchor) return;
    hide();
    anchor = target;
    const open = () => {
      const label = target.getAttribute('data-copylc-editor-hint') || target.getAttribute('data-tooltip')
        || target.getAttribute('title') || titles.get(target);
      if (!label || !target.getClientRects().length || getComputedStyle(target).visibility !== 'visible') return;
      tooltip.textContent = label;
      describedBy = target.getAttribute('aria-describedby') || '';
      target.setAttribute('aria-describedby', [describedBy, tooltip.id].filter(Boolean).join(' '));
      tooltip.showPopover();
      const bounds = target.getBoundingClientRect();
      const { width, height } = tooltip.getBoundingClientRect();
      const margin = 8;
      const below = bounds.bottom + margin;
      const above = bounds.top - height - margin;
      const preferBelow = target.getAttribute('data-tooltip-pos') === 'bottom center'
        || Boolean(target.closest('[data-copylc-navigation], #copylc-code-workspace'));
      const top = (preferBelow && below + height <= window.innerHeight) || above < margin ? below : above;
      tooltip.style.left = `${Math.max(margin, Math.min(bounds.left + (bounds.width - width) / 2,
        document.documentElement.clientWidth - width - margin))}px`;
      tooltip.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
    };
    if (keyboard) open();
    else timer = window.setTimeout(open, tooltipDelay);
  };
  document.addEventListener('pointerover', show, { signal, capture: true });
  document.addEventListener('focusin', show, { signal });
  document.addEventListener('pointerout', (event) => {
    if (anchor && !anchor.contains(event.relatedTarget as Node)) hide();
  }, { signal });
  document.addEventListener('focusout', hide, { signal });
  document.addEventListener('pointerdown', hide, { signal, capture: true });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hide(); }, { signal, capture: true });
  window.addEventListener('scroll', hide, { signal, capture: true, passive: true });
  window.addEventListener('resize', hide, { signal });
  window.addEventListener('pagehide', () => {
    controller.abort();
    hide();
    tooltip.remove();
  }, { once: true });
}
