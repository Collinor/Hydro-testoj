import { i18n } from '@hydrooj/ui-default';
import { initializeImageBackgroundRuntime } from './image-background-runtime';
import { backgroundChangeEvent } from './image-background-state';

export function initializeImageBackgroundSettings() {
  const panel = document.querySelector<HTMLElement>('[data-copylc-image-settings]');
  if (!panel || panel.dataset.copylcImageReady) return;
  panel.dataset.copylcImageReady = 'true';
  const runtime = initializeImageBackgroundRuntime();
  const controller = new AbortController();
  const { signal } = controller;
  const input = panel.querySelector<HTMLInputElement>('[data-copylc-image-file]');
  const enabled = panel.querySelector<HTMLInputElement>('[data-copylc-image-enabled]');
  const remove = panel.querySelector<HTMLButtonElement>('[data-copylc-image-remove]');
  const name = panel.querySelector<HTMLElement>('[data-copylc-image-name]');
  const status = panel.querySelector<HTMLElement>('[data-copylc-image-status]');
  let busy = false;
  let revision = 0;
  const sync = () => {
    enabled.checked = runtime.enabled;
    enabled.disabled = !runtime.name || busy;
    remove.disabled = !runtime.name || busy;
    name.textContent = runtime.name || i18n('copylc.imageNoSelection');
    if (!busy) {
      status.textContent = runtime.unavailable ? i18n('copylc.imageUnavailable')
        : !runtime.saved ? i18n('copylc.imageUnsaved') : '';
    }
  };
  async function change(action: () => Promise<void>) {
    const focused = document.activeElement;
    const current = ++revision;
    busy = true;
    sync();
    status.textContent = i18n('copylc.imageLoading');
    try {
      await action();
      if (current !== revision || signal.aborted) return;
      busy = false;
      sync();
      status.textContent = runtime.saved ? i18n('copylc.saved') : i18n('copylc.imageUnsaved');
    } catch {
      if (current !== revision || signal.aborted) return;
      busy = false;
      sync();
      status.textContent = i18n('copylc.imageInvalid');
    } finally {
      if (current === revision && !signal.aborted && document.activeElement === document.body
        && focused instanceof HTMLElement && panel.contains(focused)) {
        if (focused === remove && remove.disabled) input.focus();
        else focused.focus();
      }
    }
  }
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void change(() => runtime.select(file));
    input.value = '';
  }, { signal });
  enabled.addEventListener('change', () => {
    if (enabled.checked) void change(() => runtime.enable());
    else { runtime.disable(); sync(); }
  }, { signal });
  remove.addEventListener('click', () => { void change(() => runtime.remove()); }, { signal });
  panel.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLElement) event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, { signal });
  window.addEventListener(backgroundChangeEvent, sync, { signal });
  window.addEventListener('pagehide', () => {
    controller.abort();
    delete panel.dataset.copylcImageReady;
  }, { once: true });
  sync();
  void runtime.inspect().then(sync);
}
