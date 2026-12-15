export function fitNavigationLinks(header: HTMLElement) {
  const root = document.documentElement;
  const links = header.querySelector<HTMLElement>('.copylc-nav__links');
  const items = header.querySelector<HTMLElement>('.copylc-nav__items');
  if (!links || !items) return;
  links.removeAttribute('data-copylc-nav-icons');
  for (const property of ['font-size', 'space', 'gap']) links.style.removeProperty(`--copylc-nav-link-${property}`);
  links.style.removeProperty('--copylc-nav-center-width');
  links.style.removeProperty('--copylc-nav-center-offset');
  const style = getComputedStyle(links);
  if (root.dataset.copylcNavDynamic === 'true' || ['left', 'right'].includes(root.dataset.copylcNavEdge)
    || !style.getPropertyValue('--copylc-nav-link-padding')) {
    header.dataset.copylcNavReady = '';
    return;
  }
  if (style.position === 'absolute') {
    const bounds = header.getBoundingClientRect();
    const scale = bounds.width / header.offsetWidth || 1;
    const center = bounds.left + bounds.width / 2;
    const brand = header.querySelector('.copylc-brand').getBoundingClientRect();
    const tools = header.querySelector('.copylc-nav__tools').getBoundingClientRect();
    const account = header.querySelector('.copylc-nav__account').getBoundingClientRect();
    const right = account.width ? Math.min(account.left, tools.left) : tools.left;
    const navGap = Number.parseFloat(getComputedStyle(header.querySelector('.copylc-nav')).columnGap);
    const gap = Math.max(Number.parseFloat(getComputedStyle(items).columnGap), navGap) * scale;
    const width = Math.max(0, 2 * Math.min(center - brand.right - gap, right - center - gap)) / scale;
    links.style.setProperty('--copylc-nav-center-width', `${width}px`);
  }
  const labels = [...links.querySelectorAll<HTMLElement>('.copylc-nav__label')];
  if (!labels.length) {
    header.dataset.copylcNavReady = '';
    return;
  }
  const width = links.clientWidth;
  const widths = labels.map((label) => {
    const range = document.createRange();
    range.selectNodeContents(label);
    return Math.ceil(range.getBoundingClientRect().width);
  });
  const primary = labels.filter((label) => label.parentElement.hasAttribute('data-copylc-nav-primary'));
  const first = primary.length ? labels.indexOf(primary[0]) : 0;
  const last = primary.length ? labels.indexOf(primary.at(-1)) : labels.length - 1;
  const primaryWidth = widths.slice(first, last + 1).reduce((total, value) => total + value, 0);
  const leftWidth = widths.slice(0, first).reduce((total, value) => total + value, 0) + primaryWidth / 2;
  const rightWidth = widths.slice(last + 1).reduce((total, value) => total + value, 0) + primaryWidth / 2;
  const leftGaps = first + (last - first) / 2;
  const rightGaps = labels.length - 1 - last + (last - first) / 2;
  const defaultGap = Number.parseFloat(style.getPropertyValue('--copylc-nav-link-gap')) || 22;
  if (primary.length && (leftWidth + defaultGap * leftGaps > width / 2
    || rightWidth + defaultGap * rightGaps > width / 2)) {
    links.setAttribute('data-copylc-nav-icons', '');
    links.style.removeProperty('--copylc-nav-center-width');
    const extraWidth = Math.max(0, ...widths.filter((value, index) => index < first || index > last));
    const scale = Math.min(1, links.clientWidth / Math.max(1, extraWidth));
    links.style.setProperty('--copylc-nav-link-font-size', `${Number.parseFloat(style.fontSize) * scale}px`);
  } else {
    const gap = Math.min(defaultGap, Math.max(0, Math.min((width / 2 - leftWidth) / Math.max(1, leftGaps),
      (width / 2 - rightWidth) / Math.max(1, rightGaps))));
    const scale = Math.min(1, Math.max(0, Math.min((width / 2 - gap * leftGaps) / Math.max(1, leftWidth),
      (width / 2 - gap * rightGaps) / Math.max(1, rightWidth))));
    links.style.setProperty('--copylc-nav-link-font-size', `${Number.parseFloat(style.fontSize) * scale}px`);
    links.style.setProperty('--copylc-nav-link-gap', `${gap}px`);
    const start = labels[first].parentElement.getBoundingClientRect();
    const end = labels[last].parentElement.getBoundingClientRect();
    const bounds = header.getBoundingClientRect();
    const zoom = bounds.width / header.offsetWidth || 1;
    links.style.setProperty('--copylc-nav-center-offset', `${(bounds.left + bounds.width / 2 - (start.left + end.right) / 2) / zoom}px`);
  }
  header.dataset.copylcNavReady = '';
}

export function prepareNavigationLayout() {
  const root = document.documentElement;
  let header: HTMLElement;
  let frame = 0;
  let stopped = false;
  let observer: MutationObserver;
  let resize: ResizeObserver;
  const layout = () => {
    frame = 0;
    if (stopped) return;
    header ||= document.querySelector<HTMLElement>('[data-copylc-navigation]');
    if (!header || !document.querySelector('[data-copylc-nav-status]')) return;
    observer.disconnect();
    resize.observe(header);
    fitNavigationLinks(header);
    const bounds = header.getBoundingClientRect();
    const scale = bounds.width / header.offsetWidth || 1;
    root.style.setProperty('--copylc-nav-height', `${bounds.height / scale + (root.dataset.copylcNavDynamic === 'true' ? 24 : 0)}px`);
  };
  function schedule() { if (!stopped) frame ||= requestAnimationFrame(layout); }
  resize = new ResizeObserver(schedule);
  observer = new MutationObserver(layout);
  observer.observe(root, { subtree: true, childList: true });
  window.addEventListener('resize', schedule);
  document.fonts.ready.then(schedule);
  document.addEventListener('DOMContentLoaded', layout, { once: true });
  window.addEventListener('copylc-navigation-initialized', () => {
    stopped = true;
    observer.disconnect();
    resize.disconnect();
    window.removeEventListener('resize', schedule);
    cancelAnimationFrame(frame);
  }, { once: true });
  window.addEventListener('pagehide', () => {
    stopped = true;
    observer.disconnect();
    resize.disconnect();
    window.removeEventListener('resize', schedule);
    cancelAnimationFrame(frame);
  }, { once: true });
}
