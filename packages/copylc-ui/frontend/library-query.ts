import parser, { type SearchParserResult } from '@hydrooj/utils/lib/search';

const categoryQuery = { keywords: ['category'], alwaysArray: true, tokenize: true, offsets: true };
const completionDelay = 350;

export function initializeLibraryQuery(query: HTMLInputElement, categories: Element) {
  const field = query.closest('.copylc-library-search-field');
  const editor = field?.querySelector<HTMLElement>('.copylc-library-search-editor');
  if (!editor) return;
  const input = editor.querySelector<HTMLInputElement>('[data-copylc-library-query]');
  const tags = editor.querySelector('.copylc-library-query-tags');
  const labels = new Map([...categories.querySelectorAll<HTMLElement>('[data-copylc-category]')]
    .map((link) => [link.dataset.copylcCategory, link.textContent.trim()]));
  let values: string[] = [];
  let timer: ReturnType<typeof setTimeout>;
  let lastQuery = query.value;

  const sync = () => {
    const filters = parser.stringify({ category: values }, categoryQuery);
    const next = [input.value.trim(), filters].filter(Boolean).join(' ');
    if (next === query.value) return;
    lastQuery = next;
    query.value = next;
    query.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const focusInput = () => {
    input.focus({ preventScroll: true });
    input.setSelectionRange(0, 0);
  };
  const render = () => {
    tags.replaceChildren(...values.map((value) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'copylc-library-query-tag';
      const label = labels.get(value) || value;
      button.append(label);
      button.setAttribute('aria-label', `${editor.dataset.removeLabel} ${label}`);
      const mark = document.createElement('span');
      mark.textContent = '×';
      mark.setAttribute('aria-hidden', 'true');
      button.append(mark);
      const token = document.createElement('span');
      token.className = 'copylc-library-query-token';
      const space = document.createElement('span');
      space.setAttribute('aria-hidden', 'true');
      space.textContent = ' ';
      token.append(button, space);
      return token;
    }));
    input.placeholder = values.length ? '' : query.placeholder;
  };
  const remove = (index: number) => {
    clearTimeout(timer);
    values.splice(index, 1);
    render();
    focusInput();
    sync();
  };
  const takeTags = () => {
    const source = input.value;
    const parsed = parser.parse(source, categoryQuery) as SearchParserResult;
    let rest = '';
    let previous = 0;
    for (const offset of parsed.offsets) {
      if (!('keyword' in offset) || offset.keyword !== 'category' || source[offset.offsetStart - 1] === '-') continue;
      const raw = source.slice(offset.offsetStart, offset.offsetEnd);
      const quote = raw.charAt('category:'.length);
      if ((quote === '"' || quote === "'") && (raw.length <= 'category:'.length + 1 || !raw.endsWith(quote))) continue;
      const items = offset.value.split(',');
      if (items.some((value) => !value)) continue;
      values.push(...items);
      rest += source.slice(previous, offset.offsetStart);
      previous = offset.offsetEnd;
    }
    if (!previous) return false;
    input.value = (rest + source.slice(previous)).trim();
    render();
    return true;
  };
  const read = (value: string) => {
    clearTimeout(timer);
    values = [];
    lastQuery = value;
    query.value = value;
    input.value = value;
    if (!takeTags()) render();
  };
  read(query.value);
  query.type = 'hidden';
  editor.hidden = false;
  tags.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const index = [...tags.querySelectorAll('button')].indexOf(event.target.closest('button'));
    if (index >= 0) remove(index);
  });
  tags.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.isComposing || !(event.target instanceof HTMLButtonElement)) return;
    const buttons = [...tags.querySelectorAll('button')];
    const index = buttons.indexOf(event.target);
    const previous = event.key === 'ArrowLeft';
    if (previous || event.key === 'ArrowRight') {
      const next = buttons[index + (previous ? -1 : 1)];
      if (next) next.focus();
      else if (!previous) focusInput();
    } else if (event.key === 'Backspace' || event.key === 'Delete') remove(index);
    else return;
    event.preventDefault();
  });
  input.addEventListener('input', (event: InputEvent) => {
    event.stopImmediatePropagation();
    clearTimeout(timer);
    if (event.isComposing) return;
    sync();
    timer = setTimeout(takeTags, completionDelay);
  }, { capture: true });
  input.addEventListener('compositionend', () => {
    sync();
    clearTimeout(timer);
    timer = setTimeout(takeTags, completionDelay);
  });
  input.addEventListener('blur', (event) => {
    if (event.relatedTarget instanceof Node && tags.contains(event.relatedTarget)) return;
    clearTimeout(timer);
    takeTags();
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || !values.length || input.selectionStart !== 0 || input.selectionEnd !== 0) return;
    if (event.key === 'Backspace') remove(values.length - 1);
    else if (event.key === 'ArrowLeft' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      tags.querySelector<HTMLElement>('.copylc-library-query-token:last-child button')?.focus();
    } else return;
    event.preventDefault();
  });
  editor.addEventListener('click', (event) => {
    if (event.target === editor) input.focus();
  });
  window.addEventListener('popstate', () => {
    read(new URL(location.href).searchParams.get('q') || '');
  });
  const observer = new MutationObserver(() => {
    if (query.value !== lastQuery) read(query.value);
  });
  observer.observe(query, { attributes: true, attributeFilter: ['value'] });
  window.addEventListener('pagehide', () => clearTimeout(timer));
}
