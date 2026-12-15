import { STATUS, STATUS_TEXTS } from '@hydrooj/common';
import { $, i18n, request } from '@hydrooj/ui-default';
import type { RootState } from '../../ui-default/components/scratchpad/reducers';

export interface PretestStore {
  getState(): RootState;
  dispatch(action: { type: string, payload?: unknown, meta?: { suppressAcknowledgement: boolean } }): unknown;
  subscribe(listener: () => void): () => void;
}

export function problemSamples(root: HTMLElement) {
  const inputs: { id: string, input: string }[] = [];
  const outputs = new Map<string, number>();
  let heading: { type: string, id: string };
  let inputIndex = 0;
  let outputIndex = 0;
  for (const element of root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, pre')) {
    if (!element.getClientRects().length) continue;
    if (element.tagName !== 'PRE') {
      const title = element.textContent.replace(/\s/g, '');
      const match = title.match(/^(SampleInput|SampleOutput|输入样例|输出样例|样例输入|样例输出)#?(\d+)?[:：]?$/i);
      heading = match ? { type: /input|输入/i.test(match[1]) ? 'input' : 'output', id: match[2] || '' } : undefined;
      continue;
    }
    const code = element.querySelector('code');
    const marker = [...element.classList, ...(code?.classList || [])]
      .map((name) => name.match(/^language-(input|output)(\d+)$/)).find(Boolean);
    const section = marker ? { type: marker[1], id: marker[2] } : heading;
    heading = undefined;
    if (!section) continue;
    const index = section.type === 'input' ? ++inputIndex : ++outputIndex;
    const id = section.id || `ordered-${index}`;
    if (section.type === 'input') inputs.push({ id, input: (code || element).textContent });
    else outputs.set(id, (outputs.get(id) || 0) + 1);
  }
  return inputs.filter((sample) => outputs.get(sample.id) === 1 && inputs.filter((item) => item.id === sample.id).length === 1)
    .map((sample, index) => ({ label: i18n('copylc.pretestSample', index + 1), input: sample.input }));
}

export function initializePretest(container: HTMLElement, problem: HTMLElement, actions = container) {
  let store: PretestStore;
  let unsubscribe: () => void;
  let runButton: HTMLButtonElement;
  let panel: HTMLElement;
  let groups: { label: string, input: string, output: string, status: string, usage: string }[] = [];
  let manual = false;
  let signature: string;
  let pending = false;
  let rid: string;
  let submitted: typeof groups = [];
  let seenRecord: unknown;
  let disposed = false;
  let notice: HTMLDialogElement;
  const setText = (element: HTMLElement, value: string) => {
    if (element.textContent !== value) element.textContent = value;
  };
  const openPanel = () => store.dispatch({ type: 'SCRATCHPAD_UI_SET_VISIBILITY', payload: { uiElement: 'pretest', visibility: true } });
  const loadSamples = () => {
    const samples = problemSamples(problem);
    const next = JSON.stringify(samples);
    if (signature === next) return;
    signature = next;
    manual = false;
    groups = samples.length ? samples.map((sample) => ({ ...sample, output: '', status: '', usage: '' }))
      : [{ label: i18n('copylc.pretestManual'), input: store.getState().pretest.input, output: '', status: '', usage: '' }];
  };
  const render = () => {
    if (!store || !groups.length) return;
    const state = store.getState();
    const record = rid && state.records.items[rid];
    if (record && record !== seenRecord) {
      seenRecord = record;
      for (const [index, group] of submitted.entries()) {
        const result = record.testCases?.find((item) => item.id === index + 1);
        const code = result?.status ?? record.status;
        group.status = code === STATUS.STATUS_ACCEPTED ? i18n('copylc.pretestCompleted') : i18n(STATUS_TEXTS[code]);
        const time = typeof result?.time === 'number' && Number.isFinite(result.time) && result.time >= 0
          ? `${result.time} ms` : i18n('copylc.pretestUnavailable');
        const memory = typeof result?.memory === 'number' && Number.isFinite(result.memory) && result.memory >= 0
          ? `${result.memory} KiB` : i18n('copylc.pretestUnavailable');
        group.usage = result || record.judgeAt ? i18n('copylc.pretestUsage', time, memory) : '';
        if (result) group.output = typeof result.message === 'string' ? result.message : result.message?.message || '';
        else if (record.compilerTexts?.length) group.output = record.compilerTexts.join('\n');
        else if (record.judgeTexts?.length) {
          group.output = record.judgeTexts.map((message) => (
            typeof message === 'string' ? message : message.message
          )).join('\n');
        }
      }
      if (record.judgeAt) pending = false;
    }
    if (runButton) {
      runButton.disabled = pending || state.ui.isPosting || state.ui.pretestWaitSec > 0;
      runButton.setAttribute('aria-disabled', String(runButton.disabled));
    }
    if (!panel) return;
    const input = panel.querySelector<HTMLTextAreaElement>('textarea.scratchpad__data-input');
    if (input) {
      input.setAttribute('aria-label', i18n('Input'));
      input.readOnly = pending;
      if (!input.parentElement.classList.contains('copylc-pretest-cell')) input.parentElement.classList.add('copylc-pretest-cell');
    }
    const output = panel.querySelector<HTMLElement>('div.scratchpad__data-input > pre');
    if (output) {
      output.contentEditable = 'false';
      output.tabIndex = 0;
      output.setAttribute('role', 'textbox');
      output.setAttribute('aria-readonly', 'true');
      output.setAttribute('aria-live', 'polite');
      output.setAttribute('aria-label', i18n('copylc.pretestOutput'));
      const cell = output.parentElement.parentElement;
      if (!cell.classList.contains('copylc-pretest-cell')) cell.classList.add('copylc-pretest-cell');
      setText(output, groups.filter((group) => group.status).map((group) => (
        `${group.label} · ${group.status}\n${group.output}${group.usage ? `\n${group.usage}` : ''}`
      ))
        .join('\n\n'));
    }
  };
  const run = async () => {
    if (!store || pending || store.getState().ui.isPosting || store.getState().ui.pretestWaitSec > 0) return;
    loadSamples();
    openPanel();
    if (!store.getState().pretest.input && signature === '[]' && !manual) {
      notice ||= document.createElement('dialog');
      if (!notice.isConnected) {
        notice.className = 'copylc-activity-dialog';
        notice.setAttribute('aria-label', i18n('Pretest'));
        const message = document.createElement('p');
        message.textContent = i18n('copylc.pretestNoSamples');
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'copylc-button';
        close.textContent = i18n('OK');
        close.addEventListener('click', () => notice.close());
        notice.append(message, close);
        notice.addEventListener('close', () => {
          manual = true;
          panel?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
        });
        document.body.append(notice);
      }
      if (!notice.open) notice.showModal();
      return;
    }
    const state = store.getState();
    pending = true;
    rid = undefined;
    seenRecord = undefined;
    const samples = problemSamples(problem);
    groups = state.pretest.input || !samples.length
      ? [{ label: i18n('copylc.pretestManual'), input: state.pretest.input, output: '', status: '', usage: '' }]
      : samples.map((sample) => ({ ...sample, output: '', status: '', usage: '' }));
    submitted = [...groups];
    submitted.forEach((group) => {
      group.output = '';
      group.status = i18n('copylc.running');
    });
    render();
    try {
      const result = request.post(UiContext.postSubmitUrl, {
        lang: state.editor.lang, code: state.editor.code, input: submitted.map((group) => group.input), pretest: true,
      });
      void Promise.resolve(store.dispatch({
        type: 'SCRATCHPAD_POST_PRETEST', payload: result, meta: { suppressAcknowledgement: true },
      })).catch(() => {});
      const response = await result;
      if (disposed) return;
      rid = response.rid;
      render();
    } catch (error) {
      if (disposed) return;
      pending = false;
      submitted.forEach((group) => { group.status = error.message || i18n('copylc.connectionError'); });
      render();
    }
  };
  const click = (event: JQuery.ClickEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    void run();
  };
  return {
    update(next: PretestStore) {
      if (!next) return;
      if (next !== store) {
        unsubscribe?.();
        store = next;
        loadSamples();
        unsubscribe = store.subscribe(render);
      }
      const button = actions.querySelector<HTMLButtonElement>('.scratchpad__toolbar__pretest');
      if (button !== runButton) {
        if (runButton) $(runButton).off('click.copylcPretest', click);
        runButton = button;
        if (runButton) $(runButton).on('click.copylcPretest', click);
      }
      const input = container.querySelector<HTMLTextAreaElement>('textarea.scratchpad__data-input');
      const host = input?.closest<HTMLElement>('.splitpane-fill');
      if (host && host !== panel) {
        panel = host;
        panel.classList.add('copylc-pretest-panel');
      }
      render();
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      if (runButton) $(runButton).off('click.copylcPretest', click);
      notice?.remove();
    },
  };
}
