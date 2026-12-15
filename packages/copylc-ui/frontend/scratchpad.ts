import { ctx, i18n } from '@hydrooj/ui-default';
import type * as Monaco from 'monaco-editor/editor';
import { initializeEditorSettings } from './editor-settings';
import { initializePretest, type PretestStore } from './pretest';
import { initializeSubmissionResults } from './submission-results';

export function initializeScratchpad() {
  const container = document.querySelector<HTMLElement>('#scratchpad');
  if (!container) return;
  const entry = document.querySelector<HTMLElement>('[name="problem-sidebar__open-scratchpad"]');
  if (entry) {
    const icon = entry.querySelector('.icon');
    entry.replaceChildren();
    if (icon) entry.append(icon);
    entry.append(` ${i18n('Open Scratchpad')} (Alt+E)`);
    entry.setAttribute('aria-controls', 'copylc-code-workspace');
    entry.setAttribute('aria-expanded', 'false');
  }
  const card = container.closest<HTMLElement>('.scratchpad-container');
  const header = card.querySelector<HTMLElement>('.copylc-pane__bar');
  const actions = card.querySelector<HTMLElement>('[data-copylc-editor-actions]');
  const problem = document.querySelector<HTMLElement>('.problem-content');
  const problemSlot = document.querySelector<HTMLElement>('.problem-content-container');
  const services = ctx as typeof ctx & {
    scratchpad?: { editor?: Monaco.editor.IStandaloneCodeEditor, monaco?: typeof Monaco, store: PretestStore };
  };
  const pretest = initializePretest(container, problem, actions);
  const settings = initializeEditorSettings(container);
  const submissions = initializeSubmissionResults(actions);
  let editor: HTMLElement;
  let configuredEditor: typeof services.scratchpad.editor;
  let optionsSubscription: { dispose(): void };
  let frame = 0;
  let revealed = false;
  let active = document.body.classList.contains('mode--scratchpad');
  const relayout = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const column = editor?.closest<HTMLElement>('.split-view-vertical');
      if (column) {
        const count = column.querySelectorAll(
          ':scope > .split-view-container > .split-view-view-visible',
        ).length;
        column.style.setProperty('--copylc-scratchpad-pane-count', String(count));
        const viewport = column.parentElement;
        const stacked = viewport.classList.contains('copylc-code-column--stacked-panels');
        const minimum = Number.parseFloat(getComputedStyle(column).minHeight) / count;
        const layout = card.closest<HTMLElement>('.copylc-problem-layout');
        const controlsHeight = header.offsetHeight + actions.offsetHeight;
        const settingsMinimum = settings.minimumHeight();
        let workspaceMinimum = controlsHeight + Math.max(minimum, settingsMinimum) + card.offsetHeight - card.clientHeight;
        if (layout && (settingsMinimum || count > 1) && !document.body.classList.contains('copylc-editor-fullscreen')
          && window.matchMedia('(max-aspect-ratio: 2/3)').matches) {
          const style = getComputedStyle(layout);
          const first = Number.parseFloat(style.getPropertyValue('--copylc-split-first')) || 1;
          const second = Number.parseFloat(style.getPropertyValue('--copylc-split-second')) || 1;
          const divider = layout.querySelector<HTMLElement>('.copylc-pane-divider');
          const share = card.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING ? first : second;
          workspaceMinimum = workspaceMinimum * (first + second) / share + divider.offsetHeight;
        }
        layout?.style.setProperty('--copylc-workspace-min-height', `${workspaceMinimum}px`);
        const needsStack = count > 1 && (stacked || editor.parentElement.clientHeight + 1 < minimum);
        if (stacked !== needsStack) viewport.classList.toggle('copylc-code-column--stacked-panels', needsStack);
      }
      services.scratchpad?.editor?.layout();
    });
  };
  const resize = new ResizeObserver(relayout);
  const update = () => {
    if (problem && problemSlot && problem.parentElement !== problemSlot) problemSlot.append(problem);
    const instance = services.scratchpad?.editor;
    if (instance && configuredEditor !== instance) {
      optionsSubscription?.dispose();
      const constrain = () => {
        const options = instance.getRawOptions();
        if (options.wordWrap !== 'off' || options.scrollbar?.horizontal !== 'auto' || options.scrollbar?.vertical !== 'hidden'
          || options.scrollbar?.verticalScrollbarSize !== 0 || options.overviewRulerLanes !== 0 || options.minimap?.enabled !== true
          || options.minimap?.side !== 'right' || options.minimap?.size !== 'fit' || options.minimap?.showSlider !== 'always') {
          instance.updateOptions({ wordWrap: 'off', scrollbar: { horizontal: 'auto', vertical: 'hidden', verticalScrollbarSize: 0 },
            overviewRulerLanes: 0,
            minimap: { enabled: true, side: 'right', size: 'fit', showSlider: 'always' } });
        }
      };
      configuredEditor = instance;
      optionsSubscription = instance.onDidChangeConfiguration(constrain);
      constrain();
    }
    const next = container.querySelector<HTMLElement>('.ScratchpadMonacoEditor');
    if (next && !next.parentElement.classList.contains('copylc-code-pane')) next.parentElement.classList.add('copylc-code-pane');
    const viewport = next?.closest('.split-view-vertical')?.parentElement;
    if (viewport && !viewport.classList.contains('copylc-code-column')) viewport.classList.add('copylc-code-column');
    relayout();
    pretest.update(services.scratchpad?.store);
    settings.update(services.scratchpad);
    submissions.update(services.scratchpad?.store);
    if (next === editor) return;
    if (editor) resize.unobserve(editor);
    editor = next;
    if (editor) resize.observe(editor);
  };
  const observer = new MutationObserver((records) => {
    if (records.some((record) => !(record.target instanceof Element)
      || !record.target.closest('.ScratchpadMonacoEditor') || record.target.matches('.ScratchpadMonacoEditor'))) update();
  });
  observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  observer.observe(actions, { childList: true, subtree: true });
  const mode = new MutationObserver(() => {
    const next = document.body.classList.contains('mode--scratchpad');
    entry?.setAttribute('aria-expanded', String(next));
    if (active && !next) {
      queueMicrotask(() => {
        if (!active) entry?.focus({ preventScroll: true });
      });
    }
    active = next;
    settings.update(services.scratchpad);
    if (!next) revealed = false;
  });
  mode.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  const shown = new MutationObserver(() => {
    if (!active || revealed || container.style.opacity !== '1') return;
    revealed = true;
    window.scrollTo(0, 0);
    header?.querySelector<HTMLButtonElement>('[name="problem-sidebar__quit-scratchpad"]')?.focus({ preventScroll: true });
  });
  shown.observe(container, { attributes: true, attributeFilter: ['style'] });
  update();
  if (header) resize.observe(header);
  resize.observe(actions);
  window.addEventListener('pagehide', () => {
    observer.disconnect();
    mode.disconnect();
    shown.disconnect();
    resize.disconnect();
    optionsSubscription?.dispose();
    pretest.dispose();
    settings.dispose();
    submissions.dispose();
    cancelAnimationFrame(frame);
  }, { once: true });
}
