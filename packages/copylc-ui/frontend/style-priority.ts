export function prepareStylePriority() {
  let priority: HTMLStyleElement;
  let source: CSSStyleSheet;
  let contents: string;
  const update = () => {
    const original = document.querySelector<HTMLLinkElement>('link[href^="/copylc-ui.css"]');
    if (!original?.sheet) return;
    if (source !== original.sheet) {
      source = original.sheet;
      contents = [...source.cssRules].map((rule) => rule.cssText).join('\n');
    }
    if (priority === [...document.head.querySelectorAll('style, link[rel="stylesheet"]')].at(-1)) return;
    const next = document.createElement('style');
    next.dataset.copylcStylePriority = '';
    next.textContent = contents;
    document.head.appendChild(next);
    priority?.remove();
    priority = next;
  };
  const observer = new MutationObserver(update);
  observer.observe(document.head, { childList: true });
  const loaded = (event: Event) => {
    if ((event.target as Element)?.matches?.('link[rel="stylesheet"]')) update();
  };
  document.addEventListener('load', loaded, true);
  window.addEventListener('pagehide', () => {
    observer.disconnect();
    document.removeEventListener('load', loaded, true);
  }, { once: true });
  update();
}
