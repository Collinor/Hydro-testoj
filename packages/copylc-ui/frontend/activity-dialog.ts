import { i18n } from '@hydrooj/ui-default';

interface ActivityDay {
  available: boolean;
  problems: { pid: string, title: string, url: string }[];
  nextPage: number | null;
}

export function activityDialog(panel: HTMLElement, dayUrl: string) {
  const dialog = panel.querySelector<HTMLDialogElement>('[data-copylc-activity-dialog]');
  const heading = dialog.querySelector<HTMLElement>('[data-copylc-activity-dialog-title]');
  const status = dialog.querySelector<HTMLElement>('[data-copylc-activity-dialog-status]');
  const list = dialog.querySelector<HTMLElement>('[data-copylc-activity-problems]');
  const more = dialog.querySelector<HTMLButtonElement>('[data-copylc-activity-more]');
  const retry = dialog.querySelector<HTMLButtonElement>('[data-copylc-activity-retry]');
  const close = dialog.querySelector<HTMLButtonElement>('[data-copylc-activity-close]');
  let controller: AbortController;
  let trigger: HTMLButtonElement;
  let selectedDate: string;
  let nextPage = 1;
  const seen = new Set<string>();
  const load = async () => {
    controller?.abort();
    const pending = new AbortController();
    controller = pending;
    if (document.activeElement === more || document.activeElement === retry) close.focus();
    more.disabled = true;
    retry.hidden = true;
    status.textContent = i18n('copylc.activityLoading');
    list.setAttribute('aria-busy', 'true');
    try {
      const url = new URL(dayUrl, location.href);
      url.searchParams.set('date', selectedDate);
      url.searchParams.set('page', String(nextPage));
      const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: pending.signal,
        headers: { Accept: 'application/json' } });
      if (!response.ok || response.redirected || !response.headers.get('content-type')?.includes('application/json')) throw new Error();
      const result: ActivityDay = await response.json();
      if (pending.signal.aborted || controller !== pending || !dialog.open) return;
      if (!result.available || !Array.isArray(result.problems)) throw new Error();
      for (const problem of result.problems) {
        if (seen.has(problem.pid)) continue;
        seen.add(problem.pid);
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = problem.url;
        link.textContent = `${problem.pid} · ${problem.title}`;
        item.appendChild(link);
        list.appendChild(item);
      }
      nextPage = result.nextPage;
      more.hidden = nextPage === null;
      status.textContent = list.childElementCount ? i18n('copylc.activityProblemScope') : i18n('copylc.activityEmpty');
      if (document.activeElement === more && more.hidden) close.focus();
    } catch {
      if (pending.signal.aborted || controller !== pending || !dialog.open) return;
      status.textContent = i18n('copylc.activityLoadError');
      more.hidden = true;
      retry.hidden = false;
      if (document.activeElement === more) retry.focus();
    } finally {
      if (controller === pending) {
        more.disabled = false;
        list.setAttribute('aria-busy', 'false');
      }
    }
  };
  close.addEventListener('click', () => dialog.close());
  more.addEventListener('click', load);
  retry.addEventListener('click', load);
  dialog.addEventListener('close', () => {
    controller?.abort();
    trigger?.focus({ preventScroll: true });
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]')]
      .filter((control) => control.getClientRects().length > 0 && !control.hidden);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });
  dialog.addEventListener('click', (event) => {
    const bounds = dialog.getBoundingClientRect();
    if (event.target === dialog && (event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom)) dialog.close();
  });
  return {
    open(button: HTMLButtonElement) {
      trigger = button;
      selectedDate = button.dataset.date;
      heading.textContent = i18n('copylc.activityProblems', selectedDate);
      nextPage = 1;
      seen.clear();
      list.replaceChildren();
      more.hidden = true;
      retry.hidden = true;
      dialog.showModal();
      close.focus();
      void load();
    },
    dispose() {
      controller?.abort();
      if (dialog.open) dialog.close();
    },
  };
}
