import {
  getScoreColor as scoreColorFor, NORMAL_STATUS, STATUS, STATUS_CODES, STATUS_TEXTS,
} from '@hydrooj/common';
import { Notification, request } from '@hydrooj/ui-default';
import type { PretestStore } from './pretest';

const verdictStyles: Partial<Record<STATUS, { color: string, icon: string }>> = {
  [STATUS.STATUS_ACCEPTED]: { color: 'var(--lc-success)', icon: 'check' },
  [STATUS.STATUS_TIME_LIMIT_EXCEEDED]: { color: 'var(--lc-verdict-tle)', icon: 'stopwatch' },
  [STATUS.STATUS_MEMORY_LIMIT_EXCEEDED]: { color: 'var(--lc-verdict-mle)', icon: 'comparison' },
  [STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED]: { color: 'var(--lc-difficulty-3-4)', icon: 'info--circle' },
  [STATUS.STATUS_RUNTIME_ERROR]: { color: 'var(--lc-verdict-re)', icon: 'close--circle' },
  [STATUS.STATUS_COMPILE_ERROR]: { color: 'var(--lc-neutral-text)', icon: 'close--circle' },
};

function submissionVerdict(status: STATUS, cases: readonly { status: STATUS }[] = []) {
  if (status === STATUS.STATUS_ACCEPTED || status === STATUS.STATUS_COMPILE_ERROR) return status;
  const failures = new Map<STATUS, number>();
  for (const result of cases) {
    if (STATUS_CODES[result.status] === 'fail') failures.set(result.status, (failures.get(result.status) || 0) + 1);
  }
  let verdict: STATUS = status;
  let highest = 0;
  for (const [failure, count] of failures) {
    if (count > highest || (count === highest && failure === status)) {
      verdict = failure;
      highest = count;
    }
  }
  return verdict;
}

async function previousBestScore(rid: string, signal: AbortSignal) {
  // The fullStatus record list returns ten submissions per page in descending ObjectId order.
  const pageSize = 10;
  let best: number | undefined;
  for (let page = 1; !signal.aborted; page++) {
    const { rdocs } = await request.get(UiContext.getSubmissionsUrl, { page });
    if (!Array.isArray(rdocs)) return undefined;
    for (const record of rdocs) {
      if (record._id >= rid || record.uid !== UserContext._id
        || !NORMAL_STATUS.includes(record.status) || !Number.isFinite(record.score)) continue;
      best = best === undefined ? record.score : Math.max(best, record.score);
    }
    if (rdocs.length < pageSize) return best;
  }
  return undefined;
}

export function initializeSubmissionResults(actions: HTMLElement) {
  const pending = new Set<string>();
  const visibleToasts = new Set<string>();
  const score = document.querySelector<HTMLElement>('[data-copylc-problem-score]');
  let scoreUpdate: AbortController;
  let latestScoreId = '';
  let store: PretestStore;
  let unsubscribe: () => void;

  const showScore = async (rid: string, value: number) => {
    if (!score || !UiContext.canViewRecord || !Number.isFinite(value) || rid <= latestScoreId) return;
    latestScoreId = rid;
    scoreUpdate?.abort();
    const { signal } = (scoreUpdate = new AbortController());
    const best = await previousBestScore(rid, signal).catch(() => undefined);
    if (signal.aborted) return;
    if (score.firstElementChild) {
      score.dataset.copylcScoreMotion = 'out';
      await Promise.allSettled(score.getAnimations().map((animation) => animation.finished));
      if (signal.aborted) return;
    }
    const link = document.createElement('a');
    link.href = decodeURIComponent(UiContext.getRecordDetailUrl).replace('{rid}', encodeURIComponent(rid));
    link.textContent = String(value);
    link.style.color = scoreColorFor(value);
    score.replaceChildren(link);
    if (best !== undefined) {
      const difference = document.createElement('span');
      difference.className = 'copylc-problem-score__difference';
      const delta = value - best;
      difference.textContent = `${delta > 0 ? '+' : ''}${delta}`;
      score.append(difference);
    }
    score.dataset.copylcScoreMotion = 'in';
  };

  const sync = () => {
    if (!store || !pending.size) return;
    const { items } = store.getState().records;
    for (const rid of pending) {
      const record = items[rid];
      const status = record?.status as STATUS;
      if (!STATUS_TEXTS[status] || ['pending', 'progress'].includes(STATUS_CODES[status])) continue;
      pending.delete(rid);
      if (NORMAL_STATUS.includes(status)) void showScore(rid, record.score);
      const verdict = submissionVerdict(status, record.testCases);
      const id = `copylc-submission-${rid}`;
      visibleToasts.add(id);
      Notification.toast({
        id,
        className: 'copylc-submission-result',
        title: STATUS_TEXTS[verdict],
        message: '',
        position: 'bottom-left',
        role: 'status',
        closeButtonProps: { 'aria-label': 'Close' },
        autoClose: 6000,
        onClose: () => { visibleToasts.delete(id); },
        ...(verdictStyles[verdict] || { color: 'var(--lc-error)', icon: 'close--circle' }),
      });
    }
  };
  const track = (event: CustomEvent<unknown>) => {
    if (typeof event.detail !== 'string' || !event.detail) return;
    pending.add(event.detail);
    sync();
  };
  actions.addEventListener('copylc-submission-created', track);
  return {
    update(next?: PretestStore) {
      if (!next || next === store) return;
      unsubscribe?.();
      store = next;
      unsubscribe = store.subscribe(sync);
      sync();
    },
    dispose() {
      actions.removeEventListener('copylc-submission-created', track);
      unsubscribe?.();
      scoreUpdate?.abort();
      for (const id of visibleToasts) Notification.dismissToast(id);
    },
  };
}
