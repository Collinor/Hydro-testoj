import { i18n } from '@hydrooj/ui-default';
import { revealPageUpdate } from './page-motion';

interface PracticeProblem {
  docId: number;
  pid?: string;
  title: string;
}

interface PracticeRecords {
  rdocs: { pid: number }[];
  pdict: Record<string, PracticeProblem>;
}

async function readJson(url: URL, signal: AbortSignal) {
  url.searchParams.set('noTemplate', '1');
  const response = await fetch(url, {
    credentials: 'same-origin', cache: 'no-store', signal, headers: { Accept: 'application/json' },
  });
  if (!response.ok || response.redirected || !response.headers.get('content-type')?.includes('application/json')) throw new Error();
  return response.json();
}

export async function readPracticeHistory(
  recordsUrl: string, profileUrl: string, signal: AbortSignal,
  onLatest: (problem: PracticeProblem | undefined) => void,
): Promise<PracticeProblem | undefined> {
  const profile = await readJson(new URL(profileUrl, location.href), signal);
  if (!Array.isArray(profile.pdocs)) throw new TypeError();
  const accepted = new Set(profile.pdocs.map((problem: PracticeProblem) => problem.docId));
  for (let page = 1; !signal.aborted; page++) {
    const url = new URL(recordsUrl, location.href);
    url.searchParams.set('page', String(page));
    const records: PracticeRecords = await readJson(url, signal);
    if (!Array.isArray(records.rdocs) || !records.pdict) throw new Error();
    if (page === 1) onLatest(records.pdict[records.rdocs[0]?.pid]);
    if (!records.rdocs.length) return undefined;
    for (const record of records.rdocs) {
      const problem = records.pdict[record.pid];
      if (problem?.docId && !accepted.has(record.pid)) return problem;
    }
  }
  return undefined;
}

export function initializeLibraryHistory() {
  const panel = document.querySelector<HTMLElement>('[data-copylc-library-history]');
  if (!panel) return;
  const latest = panel.querySelector<HTMLElement>('[data-copylc-library-latest]');
  const unresolved = panel.querySelector<HTMLElement>('[data-copylc-library-unresolved]');
  const retry = panel.querySelector<HTMLButtonElement>('[data-copylc-library-retry]');
  const listUrl = document.querySelector<HTMLFormElement>('#searchForm').action;
  let controller: AbortController;
  let loaded = false;
  const render = (target: HTMLElement, problem: PracticeProblem | undefined) => {
    target.replaceChildren();
    if (!problem?.docId) {
      target.textContent = i18n('copylc.libraryHistoryEmpty');
      revealPageUpdate(target);
      return;
    }
    const link = document.createElement('a');
    link.href = `${listUrl}/${encodeURIComponent(String(problem.docId))}`;
    link.textContent = `${problem.pid || problem.docId} · ${problem.title}`;
    link.title = link.textContent;
    target.appendChild(link);
    revealPageUpdate(target);
  };
  const load = async () => {
    if (loaded) return;
    loaded = true;
    controller = new AbortController();
    retry.hidden = true;
    panel.setAttribute('aria-busy', 'true');
    unresolved.textContent = i18n('copylc.activityLoading');
    latest.textContent = i18n('copylc.activityLoading');
    try {
      const problem = await readPracticeHistory(panel.dataset.recordsUrl, panel.dataset.profileUrl,
        controller.signal, (value) => render(latest, value));
      if (!controller.signal.aborted) render(unresolved, problem);
    } catch {
      if (controller.signal.aborted) return;
      loaded = false;
      unresolved.textContent = i18n('copylc.activityLoadError');
      if (!latest.childElementCount) latest.textContent = i18n('copylc.activityLoadError');
      retry.hidden = false;
    } finally { panel.setAttribute('aria-busy', 'false'); }
  };
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer.disconnect();
      void load();
    }
  });
  observer.observe(panel);
  retry.addEventListener('click', load);
  window.addEventListener('pagehide', () => {
    controller?.abort();
    observer.disconnect();
    retry.removeEventListener('click', load);
  }, { once: true });
}
