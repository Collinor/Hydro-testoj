import { type STATUS, STATUS_CODES, STATUS_TEXTS } from '@hydrooj/common';

const maxPreviewPoints = 100;
const previewPointGrids = [
  { capacity: 5 * 6, columns: 6 },
  { capacity: 8 * 8, columns: 8 },
  { capacity: maxPreviewPoints, columns: 10 },
];

interface ProblemPreview {
  udoc?: { uname?: string };
  pdoc?: {
    config?: { count?: number, timeMin?: number, timeMax?: number, memoryMin?: number, memoryMax?: number } | string;
  };
}

interface RecordPreview {
  rdoc?: { testCases?: { id?: number, status: STATUS }[] };
}

async function readDetails<T>(href: string, signal: AbortSignal): Promise<T> {
  if (!href) throw new Error();
  const url = new URL(href, location.href);
  if (url.origin !== location.origin) throw new Error();
  const response = await fetch(url, {
    headers: { Accept: 'application/json' }, credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error();
  return response.json();
}

function limit(minimum: number | undefined, maximum: number | undefined, unit: string) {
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) return undefined;
  return `${minimum === maximum ? maximum : `${minimum}–${maximum}`} ${unit}`;
}

export function populateLibraryPreview(card: HTMLElement, template: HTMLTemplateElement, recordUrl: string, signal: AbortSignal) {
  const fragment = template.content.cloneNode(true) as DocumentFragment;
  const heading = fragment.querySelector('.copylc-preview-heading');
  const results = fragment.querySelector('.copylc-preview-results');
  const score = card.querySelector('.copylc-card-score');
  const acceptance = card.querySelector('.copylc-card-acceptance');
  const setField = (name: string, value: string | number | undefined) => {
    if (value !== undefined) card.querySelector(`[data-copylc-preview-field="${name}"]`).textContent = String(value);
  };
  heading.prepend(card.querySelector('.copylc-card-header'), card.querySelector('.copylc-card-title'));
  results.querySelector('.copylc-preview-score').prepend(score);
  const tags = card.querySelector('.copylc-card-tags');
  const lower = document.createElement('div');
  lower.className = 'copylc-preview-lower';
  lower.append(results, tags);
  card.replaceChildren(heading, lower);
  card.classList.add('copylc-library-card--preview');
  setField('acceptance', acceptance.textContent);
  setField('nSubmit', acceptance.getAttribute('data-submissions') ?? undefined);
  setField('nAccept', acceptance.getAttribute('data-accepted') ?? undefined);
  const problemUrl = card.querySelector<HTMLAnchorElement>('.copylc-card-id').href;
  const problem = readDetails<ProblemPreview>(problemUrl, signal);
  void problem.then(({ udoc, pdoc }) => {
    if (signal.aborted) return;
    setField('author', udoc?.uname || undefined);
    const config = pdoc?.config;
    if (!config || typeof config === 'string') return;
    setField('time', limit(config.timeMin, config.timeMax, 'ms'));
    setField('memory', limit(config.memoryMin, config.memoryMax, 'MiB'));
  }).catch(() => {});

  const status = results.querySelector<HTMLElement>('[data-copylc-preview-points-status]');
  const points = results.querySelector<HTMLOListElement>('.copylc-preview-points');
  const pointData = recordUrl
    ? readDetails<RecordPreview>(recordUrl, signal).then(({ rdoc }) => rdoc?.testCases)
    : problem.then(({ pdoc }) => {
      const config = pdoc?.config;
      const count = config && typeof config !== 'string' ? config.count : 0;
      return Number.isSafeInteger(count) && count > 0
        ? Array.from({ length: Math.min(count, maxPreviewPoints) }, (_, index) => ({ id: index + 1, status: undefined }))
        : [];
    });
  void pointData.then((cases) => {
    if (signal.aborted) return;
    if (!Array.isArray(cases) || !cases.length) {
      status.textContent = status.dataset.empty;
      return;
    }
    const testCases = cases.slice(0, maxPreviewPoints);
    const items = testCases.map((testcase, index) => {
      const point = document.createElement('li');
      const label = document.createElement('span');
      const key = STATUS_TEXTS[testcase.status];
      const verdict = key && (window.HydroExports?.i18n(key) ?? key);
      point.dataset.verdict = recordUrl ? STATUS_CODES[testcase.status] || 'ignored' : 'unjudged';
      if (recordUrl && testcase.status !== undefined) point.dataset.copylcVerdict = String(testcase.status);
      point.style.setProperty('--copylc-preview-point-index', String(index));
      label.className = 'copylc-sr-only';
      label.textContent = `#${testcase.id ?? index + 1} · ${recordUrl ? verdict || '—' : score.textContent.trim()}`;
      point.title = label.textContent;
      point.append(label);
      return point;
    });
    const layout = previewPointGrids.find(({ capacity }) => items.length <= capacity);
    points.style.setProperty('--copylc-preview-point-columns', String(layout.columns));
    points.replaceChildren(...items);
    points.hidden = false;
    status.hidden = true;
  }).catch(() => {
    if (!signal.aborted) status.textContent = status.dataset.error;
  });
}
