import { i18n } from '@hydrooj/ui-default';

export function initializeEditorFullscreen(card: HTMLElement, prepare: () => void, relayout: () => void) {
  const button = card.querySelector<HTMLButtonElement>('[data-copylc-editor-fullscreen]');
  const handle = card.querySelector<HTMLButtonElement>('[data-copylc-pane-drag]');
  const obscured = new Map<HTMLElement, boolean>();
  const controller = new AbortController();
  const { signal } = controller;
  let active = false;
  let focus: HTMLElement;
  let scroll: { x: number, y: number };
  const set = (next: boolean, restoreFocus = true) => {
    if (next === active) return;
    prepare();
    active = next;
    if (active) {
      focus = document.activeElement instanceof HTMLElement ? document.activeElement : button;
      scroll = { x: window.scrollX, y: window.scrollY };
      for (let branch = card; branch !== document.body; branch = branch.parentElement) {
        for (const sibling of branch.parentElement.children) {
          if (!(sibling instanceof HTMLElement) || sibling === branch || sibling.matches(
            'script, style, link, .copylc-bubble-background, .copylc-image-background, .copylc-tooltip,'
            + ' .hydro-notifications, :has(> .hydro-notifications)',
          )) continue;
          obscured.set(sibling, sibling.inert);
          sibling.inert = true;
          sibling.classList.add('copylc-fullscreen-obscured');
        }
      }
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
    } else {
      for (const [element, inert] of obscured) {
        element.inert = inert;
        element.classList.remove('copylc-fullscreen-obscured');
      }
      obscured.clear();
      card.removeAttribute('role');
      card.removeAttribute('aria-modal');
    }
    document.body.classList.toggle('copylc-editor-fullscreen', active);
    handle.disabled = active;
    button.setAttribute('aria-pressed', String(active));
    const label = i18n(active ? 'copylc.editorRestore' : 'copylc.editorFullscreen');
    button.setAttribute('aria-label', label);
    button.title = label;
    if (active) button.focus({ preventScroll: true });
    else if (restoreFocus) {
      window.scrollTo(scroll.x, scroll.y);
      if (focus?.isConnected && !focus.closest('[inert]')) focus.focus({ preventScroll: true });
    }
    relayout();
  };
  button.addEventListener('click', () => set(!active), { signal });
  document.addEventListener('keydown', (event) => {
    if (!active) return;
    if (event.key === 'Escape') {
      if (card.querySelector('[data-copylc-editor-settings][aria-expanded="true"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      set(false);
    } else if (event.key === 'Tab') {
      const controls = [
        ...card.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]'),
        ...document.querySelectorAll<HTMLButtonElement>('.copylc-submission-result button'),
      ]
        .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled')
          && !element.closest('[inert]') && element.checkVisibility());
      const destination = event.shiftKey ? controls.at(-1) : controls[0];
      const boundary = event.shiftKey ? controls[0] : controls.at(-1);
      const focused = document.activeElement;
      if (destination && (focused === boundary || !(focused instanceof HTMLElement) || !controls.includes(focused))) {
        event.preventDefault();
        destination.focus();
      }
    }
  }, { capture: true, signal });
  return {
    get active() { return active; },
    exit(restoreFocus = true) { set(false, restoreFocus); },
    dispose() { set(false, false); controller.abort(); },
  };
}
