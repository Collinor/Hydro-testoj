import { i18n, loadMonaco } from '@hydrooj/ui-default';
import type * as Monaco from 'monaco-editor/editor';
import { hc_black, hc_light, vs, vs_dark } from 'monaco-editor/editor/standalone/common/themes.js';
import type { PretestStore } from './pretest';
import {
  editorBackgroundTransparent, editorTheme, type EditorThemeName, editorThemes,
  isEditorTheme, loadEditorTheme, selectEditorBackground, selectEditorTheme,
} from './theme';

interface SettingsService {
  store: PretestStore;
  editor?: Monaco.editor.IStandaloneCodeEditor;
  monaco?: typeof Monaco;
}

export function initializeEditorSettings(container: HTMLElement) {
  const card = container.closest('.scratchpad-container');
  const toggle = card.querySelector<HTMLButtonElement>('[data-copylc-editor-settings]');
  const actions = card.querySelector<HTMLElement>('[data-copylc-editor-actions]');
  let service: SettingsService;
  let unsubscribe: () => void;
  let visible = false;
  let disposed = false;
  let draftTheme: EditorThemeName;
  let definition: Monaco.editor.IStandaloneThemeData;
  let previewRevision = 0;
  let tokens: Monaco.Token[][] = [];
  let lines: string[] = [];
  const form = document.createElement('form');
  form.id = 'copylc-editor-settings';
  form.className = 'copylc-editor-settings';
  form.hidden = true;
  form.setAttribute('aria-label', i18n('Settings'));
  const body = document.createElement('div');
  body.className = 'copylc-editor-settings__body';
  const fields = document.createElement('div');
  fields.className = 'copylc-editor-settings__fields';
  const language = document.createElement('label');
  language.dataset.copylcEditorLanguage = '';
  language.textContent = i18n('Code language');
  fields.append(language);
  const numberField = (name: string, label: string) => {
    const wrapper = document.createElement('label');
    wrapper.textContent = label;
    const input = document.createElement('input');
    input.name = name;
    input.className = 'textbox';
    input.type = 'number';
    input.step = '1';
    input.required = true;
    input.min = '1';
    wrapper.append(input);
    fields.append(wrapper);
    return input;
  };
  const fontSize = numberField('fontSize', i18n('copylc.fontSize'));
  fontSize.min = '6';
  fontSize.max = '100';
  const tabSize = numberField('tabSize', i18n('copylc.tabSize'));
  const themeLabel = document.createElement('label');
  themeLabel.textContent = i18n('copylc.editorTheme');
  const theme = document.createElement('select');
  theme.name = 'theme';
  theme.className = 'select';
  theme.append(new Option(i18n('copylc.lightTheme'), 'light'), new Option(i18n('copylc.darkTheme'), 'dark'));
  for (const [name, label] of Object.entries(editorThemes)) theme.append(new Option(label, name));
  themeLabel.append(theme);
  fields.append(themeLabel);
  const backgroundLabel = document.createElement('label');
  backgroundLabel.className = 'copylc-editor-settings__toggle';
  const transparent = document.createElement('input');
  transparent.type = 'checkbox';
  transparent.name = 'transparentBackground';
  backgroundLabel.append(transparent, document.createTextNode(i18n('copylc.editorTransparentBackground')));
  fields.append(backgroundLabel);
  const previewSection = document.createElement('section');
  previewSection.className = 'copylc-editor-settings__preview';
  const title = document.createElement('h2');
  title.textContent = i18n('copylc.codeTemplate');
  const preview = document.createElement('pre');
  preview.tabIndex = 0;
  preview.setAttribute('aria-label', i18n('copylc.codeTemplate'));
  previewSection.append(title, preview);
  body.append(fields, previewSection);
  const footer = document.createElement('div');
  footer.className = 'copylc-editor-settings__footer';
  const feedback = document.createElement('span');
  feedback.setAttribute('role', 'status');
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'copylc-button';
  apply.textContent = i18n('copylc.applySettings');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'copylc-button';
  cancel.textContent = i18n('Cancel');
  footer.append(feedback, apply, cancel);
  form.append(body, footer);
  container.parentElement.append(form);
  const paint = () => {
    if (!visible) return;
    if (fontSize.validity.valid) preview.style.fontSize = `${fontSize.valueAsNumber}px`;
    if (tabSize.validity.valid) preview.style.tabSize = tabSize.value;
    if (!definition) return;
    const base = { vs, 'vs-dark': vs_dark, 'hc-black': hc_black, 'hc-light': hc_light }[definition.base];
    const colors = { ...(definition.inherit ? base.colors : {}), ...definition.colors };
    preview.style.background = transparent.checked ? 'var(--lc-content-surface)' : colors['editor.background'];
    preview.style.color = colors['editor.foreground'];
    preview.style.colorScheme = definition.base === 'vs' || definition.base === 'hc-light' ? 'light' : 'dark';
    const rules: Monaco.editor.ITokenThemeRule[] = [
      ...(definition.inherit ? base.rules : []),
      { token: '', foreground: colors['editor.foreground']?.slice(1) },
      ...definition.rules,
    ];
    const fragment = document.createDocumentFragment();
    lines.forEach((line, index) => {
      const entries = tokens[index] || [];
      if (!entries.length) fragment.append(document.createTextNode(line));
      entries.forEach((token, position) => {
        const span = document.createElement('span');
        span.textContent = line.slice(token.offset, entries[position + 1]?.offset);
        const matches = rules.map((rule, order) => ({ ...rule, order }))
          .filter((item) => !item.token || token.type === item.token || token.type.startsWith(`${item.token}.`))
          .sort((first, second) => second.token.length - first.token.length || second.order - first.order);
        const foreground = matches.find((item) => item.foreground)?.foreground;
        if (foreground) span.style.color = `#${foreground}`;
        const fontStyle = matches.find((item) => item.fontStyle !== undefined)?.fontStyle || '';
        span.style.fontStyle = fontStyle.includes('italic') ? 'italic' : 'normal';
        span.style.fontWeight = fontStyle.includes('bold') ? 'bold' : 'normal';
        span.style.textDecoration = [fontStyle.includes('underline') ? 'underline' : '',
          fontStyle.includes('strikethrough') ? 'line-through' : ''].filter(Boolean).join(' ');
        fragment.append(span);
      });
      if (index < lines.length - 1) fragment.append(document.createTextNode('\n'));
    });
    preview.replaceChildren(fragment);
  };
  const loadPreview = async () => {
    const current = ++previewRevision;
    apply.disabled = true;
    preview.setAttribute('aria-busy', 'true');
    feedback.textContent = i18n('copylc.themeLoading');
    try {
      const next = await loadEditorTheme(draftTheme, service.monaco);
      if (disposed || !visible || current !== previewRevision) return;
      definition = next;
      feedback.textContent = '';
      paint();
    } catch {
      if (!disposed && visible && current === previewRevision) feedback.textContent = i18n('copylc.themeLoadError');
    } finally {
      if (!disposed && current === previewRevision) {
        apply.disabled = false;
        preview.setAttribute('aria-busy', 'false');
      }
    }
  };
  const close = () => {
    if (service?.store.getState().ui.activePage === 'settings') {
      service.store.dispatch({ type: 'SCRATCHPAD_SWITCH_TO_PAGE', payload: 'problem' });
    }
    toggle.focus({ preventScroll: true });
  };
  toggle.addEventListener('click', () => {
    if (visible) close();
    else service?.store.dispatch({ type: 'SCRATCHPAD_SWITCH_TO_PAGE', payload: 'settings' });
  });
  toggle.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !visible) return;
    event.preventDefault();
    close();
  });
  form.addEventListener('input', paint);
  apply.addEventListener('click', () => form.requestSubmit());
  theme.addEventListener('change', () => {
    if (!isEditorTheme(theme.value)) return;
    draftTheme = theme.value;
    void loadPreview();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!service || apply.disabled || !form.reportValidity()) return;
    const values = { fontSize: fontSize.valueAsNumber, tabSize: tabSize.valueAsNumber };
    apply.disabled = true;
    cancel.disabled = true;
    feedback.textContent = '';
    try {
      const { customOptions } = await loadMonaco([]);
      await loadEditorTheme(draftTheme, service.monaco);
      if (disposed || !visible) return;
      Object.assign(customOptions, values);
      for (const [setting, value] of Object.entries(values)) {
        service.store.dispatch({ type: 'SCRATCHPAD_SETTING_UPDATE', payload: { setting, value } });
      }
      service.editor?.getModel()?.updateOptions({ tabSize: values.tabSize });
      selectEditorBackground(transparent.checked);
      selectEditorTheme(draftTheme);
      close();
    } catch {
      if (!disposed) feedback.textContent = i18n('copylc.settingsError');
    } finally {
      apply.disabled = false;
      cancel.disabled = false;
    }
  });
  cancel.addEventListener('click', close);
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      form.requestSubmit();
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  const sync = () => {
    const next = service?.store.getState().ui.activePage === 'settings' && document.body.classList.contains('mode--scratchpad');
    const entering = next && !visible;
    visible = next;
    form.hidden = !visible;
    actions.hidden = visible;
    toggle.setAttribute('aria-expanded', String(visible));
    const label = i18n(visible ? 'copylc.editorCloseSettings' : 'Settings');
    toggle.title = label;
    container.classList.toggle('copylc-code-settings', visible);
    const column = container.querySelector<HTMLElement>('.copylc-code-column');
    if (column) {
      column.inert = visible;
      if (visible) column.setAttribute('aria-hidden', 'true');
      else column.removeAttribute('aria-hidden');
    }
    if (entering) {
      const config = service.store.getState().ui.settings.config;
      fontSize.value = String(service.editor?.getOption(service.monaco.editor.EditorOption.fontSize) ?? config.fontSize ?? 14);
      tabSize.value = String(service.editor?.getModel()?.getOptions().tabSize ?? config.tabSize ?? 4);
      feedback.textContent = '';
      draftTheme = editorTheme();
      theme.value = draftTheme;
      transparent.checked = editorBackgroundTransparent();
      definition = undefined;
      const current = service.editor?.getValue() || UiContext.codeTemplate;
      const code = current || '{\n\t"message": "Hello, world!",\n\t"value": 42\n}';
      lines = code.split(/\r\n|\r|\n/);
      tokens = service.monaco?.editor.tokenize(code, current ? service.editor?.getModel()?.getLanguageId() || 'plaintext' : 'json') || [];
      const options = service.editor?.getRawOptions();
      preview.style.fontFamily = options?.fontFamily || 'monospace';
      paint();
      void loadPreview();
    }
  };
  return {
    minimumHeight() {
      if (!visible) return 0;
      const style = getComputedStyle(body);
      return footer.offsetHeight + (fields.firstElementChild as HTMLElement).offsetHeight
        + Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    },
    update(next?: SettingsService) {
      if (!next) return;
      toggle.disabled = false;
      if (service?.store !== next.store) {
        unsubscribe?.();
        service = next;
        unsubscribe = next.store.subscribe(sync);
      } else service = next;
      sync();
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      form.remove();
    },
  };
}
