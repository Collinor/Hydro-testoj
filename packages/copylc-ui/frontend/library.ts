import parser, { SearchParserResult } from '@hydrooj/utils/lib/search';
import { initializeLibraryCards } from './library-cards';
import { initializeLibraryCovers } from './library-cover';
import { initializeLibraryLayout } from './library-layout';
import { initializeLibraryQuery } from './library-query';

export function initializeLibrary() {
  const library = document.querySelector<HTMLElement>('.copylc-library');
  const dialog = document.querySelector<HTMLDialogElement>('#copylc-library-dialog');
  if (!library || !dialog) return;
  const parserOptions = { keywords: ['category', 'difficulty', 'namespace'], alwaysArray: true, tokenize: true };
  const search = library.querySelector<HTMLInputElement>('[name="q"]');
  const categories = library.querySelector('[data-copylc-library-categories]');
  const sort = library.querySelector<HTMLSelectElement>('[name="sort"]');
  const updateCategories = () => {
    const query = parser.parse(search.value || '', parserOptions) as SearchParserResult;
    const selected = query.category || [];
    for (const link of categories.querySelectorAll<HTMLAnchorElement>('[data-copylc-category]')) {
      const name = link.dataset.copylcCategory;
      const active = selected.includes(name);
      const url = new URL(link.href);
      const next = { ...query, category: active ? selected.filter((value) => value !== name) : [...selected, name] };
      url.searchParams.set('q', parser.stringify(next, parserOptions));
      url.searchParams.set('sort', sort.value);
      link.href = url.href;
      link.classList.toggle('selected', active);
      if (active) {
        link.setAttribute('aria-current', 'true');
      } else link.removeAttribute('aria-current');
    }
  };
  updateCategories();
  initializeLibraryQuery(search, categories);
  initializeLibraryCards(library);
  initializeLibraryCovers(library);
  initializeLibraryLayout(library, dialog);
  const difficultyDialog = document.querySelector<HTMLDialogElement>('#copylc-difficulty-dialog');
  library.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[data-copylc-tag-toggle]')) {
      library.toggleAttribute('data-copylc-tags-hidden');
      library.dispatchEvent(new Event('copylc:library-view'));
    } else if (event.target.closest('[data-copylc-difficulty-open]')) difficultyDialog?.showModal();
  });
  search.addEventListener('input', updateCategories);
  sort.addEventListener('change', updateCategories);
  const body = dialog.querySelector('.copylc-library-dialog__body');
  const title = dialog.querySelector('#copylc-library-dialog-title');
  const triggers = [...library.querySelectorAll<HTMLButtonElement>('[data-copylc-library-open]')];
  let activePanel: HTMLElement;
  let trigger: HTMLButtonElement;
  const restore = () => {
    if (activePanel && body.firstElementChild) activePanel.appendChild(body.firstElementChild);
    activePanel = undefined;
    trigger?.focus({ preventScroll: true });
  };
  const open = (button: HTMLButtonElement) => {
    const panel = library.querySelector<HTMLElement>(`[data-copylc-library-panel="${button.dataset.copylcLibraryOpen}"]`);
    if (!panel?.firstElementChild) return;
    activePanel = panel;
    trigger = button;
    title.textContent = button.textContent;
    body.appendChild(panel.firstElementChild);
    dialog.showModal();
  };
  const handlers = triggers.map((button) => {
    const handler = () => open(button);
    button.addEventListener('click', handler);
    return () => button.removeEventListener('click', handler);
  });
  const close = () => dialog.close();
  const closeButton = dialog.querySelector('[data-copylc-library-close]');
  closeButton.addEventListener('click', close);
  dialog.addEventListener('close', restore);
  const observer = new ResizeObserver(() => {
    if (dialog.open && !trigger.getClientRects().length) dialog.close();
  });
  observer.observe(library);
  window.addEventListener('pagehide', () => {
    observer.disconnect();
    search.removeEventListener('input', updateCategories);
    sort.removeEventListener('change', updateCategories);
    handlers.forEach((dispose) => dispose());
    closeButton.removeEventListener('click', close);
    dialog.removeEventListener('close', restore);
  }, { once: true });
}
