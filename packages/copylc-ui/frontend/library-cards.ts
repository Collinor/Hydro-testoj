import { mountLibraryCover } from './library-cover';
import { populateLibraryPreview } from './library-preview';

const viewStorageKey = 'copylc-ui/library-view';
const previewSharedFields = [
  ['.copylc-card-id', '.copylc-card-id'],
  ['.copylc-card-title', '.copylc-card-title'],
  ['.copylc-card-difficulty', '.copylc-card-difficulty'],
  ['.copylc-card-score', '.copylc-card-score'],
  ['.copylc-card-acceptance', '[data-copylc-preview-field="acceptance"]'],
];

function fitTags(...areas: HTMLElement[]) {
  const groups = areas.map((area) => ({ area, tags: [...area.querySelectorAll<HTMLElement>(':scope > .text-orange, .problem__tag')] }));
  for (const { tags } of groups) for (const tag of tags) tag.style.display = 'inline-flex';
  const measured = groups.map(({ area, tags }) => {
    const style = getComputedStyle(area);
    return { tags, widths: tags.map((tag) => Number.parseFloat(getComputedStyle(tag).width)),
      available: Number.parseFloat(style.width), gap: Number.parseFloat(style.columnGap) || 0 };
  });
  for (const { tags, widths, available, gap } of measured) {
    let row = 0;
    let used = 0;
    tags.forEach((tag, index) => {
      const width = widths[index];
      if (width > available) {
        tag.style.display = 'none';
        return;
      }
      if (used && used + gap + width > available) {
        row++;
        used = 0;
      }
      if (row >= 2) tag.style.display = 'none';
      else used += (used ? gap : 0) + width;
    });
  }
}

function fitCardContents(cards: HTMLElement[]) {
  const entries = cards.map((card) => ({
    card,
    rows: [...card.querySelectorAll<HTMLElement>('.copylc-card-header, .copylc-card-statistics')],
    title: card.querySelector<HTMLElement>('.copylc-card-title'),
    score: card.querySelector<HTMLElement>('.copylc-card-score'),
    acceptance: card.querySelector<HTMLElement>('.copylc-card-acceptance'),
    tags: card.querySelector<HTMLElement>('.copylc-card-tags'),
  }));
  for (const { card, rows } of entries) {
    card.style.removeProperty('--copylc-card-padding-inline');
    card.style.removeProperty('--copylc-card-row-gap');
    card.style.removeProperty('--copylc-card-padding-block');
    for (const row of rows) row.style.width = 'max-content';
  }
  const widths = entries.map(({ rows }) => Math.max(...rows.map((row) => Number.parseFloat(getComputedStyle(row).width))));
  for (const { rows } of entries) for (const row of rows) row.style.removeProperty('width');
  const insets = entries.map(({ card }, index) => {
    const inlinePadding = Number.parseFloat(getComputedStyle(card).paddingLeft);
    const available = card.clientWidth - widths[index];
    return available < inlinePadding * 2 ? Math.max(0, available / 2) : undefined;
  });
  entries.forEach(({ card }, index) => {
    if (insets[index] !== undefined) card.style.setProperty('--copylc-card-padding-inline', `${insets[index]}px`);
  });
  const measurements = entries.map(({ card, rows, title, score, acceptance, tags }) => {
    const style = getComputedStyle(card);
    const line = Number.parseFloat(getComputedStyle(title).lineHeight);
    const fixedHeight = rows[0].offsetHeight + Math.max(score.offsetHeight, acceptance.offsetHeight) + tags.offsetHeight;
    const available = card.clientHeight - fixedHeight;
    const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    const remaining = available - line * 3;
    const rowGap = Math.max(0, Math.min(Number.parseFloat(style.rowGap), (remaining - padding) / 3));
    const vertical = Math.max(0, Math.min(padding, remaining - rowGap * 3));
    const lines = Math.max(1, Math.min(3, Math.floor((available - vertical - rowGap * 3) / line)));
    return { card, title, rowGap, vertical, lines };
  });
  for (const { card, title, rowGap, vertical, lines } of measurements) {
    card.style.setProperty('--copylc-card-row-gap', `${rowGap}px`);
    card.style.setProperty('--copylc-card-padding-block', `${vertical / 2}px`);
    title.style.setProperty('-webkit-line-clamp', String(lines));
    title.style.setProperty('line-clamp', String(lines));
  }
  fitTags(...entries.map(({ tags }) => tags));
  for (const { card } of entries) card.dispatchEvent(new Event('copylc:card-layout'));
}

export function fitLibraryCards(library: HTMLElement) {
  const cardMode = library.dataset.copylcLibraryView === 'cards' && !!library.querySelector('.copylc-library-content.display-mode');
  for (const article of library.querySelectorAll<HTMLElement>('.copylc-library-item[data-star]')) {
    const form = article.querySelector<HTMLFormElement>('.star-form');
    if (!form) continue;
    const slot = article.querySelector(cardMode ? '.copylc-card-identity' : '.copylc-library-name');
    if (form.parentElement !== slot) {
      if (cardMode) slot.append(form);
      else slot.prepend(form);
    }
    const button = form.querySelector('.star');
    button.setAttribute('aria-label', article.dataset.copylcStarLabel);
    button.setAttribute('aria-pressed', String(button.classList.contains('activated')));
  }
  if (!cardMode) return false;
  const list = library.querySelector<HTMLElement>('.copylc-library-items');
  const cards = [...library.querySelectorAll<HTMLElement>('.copylc-library-item > .copylc-library-card')];
  if (!list || !cards.length) return true;
  const style = getComputedStyle(list);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const maximum = Number.parseFloat(style.getPropertyValue('--copylc-library-card-max-width'));
  const maxColumns = Number.parseInt(style.getPropertyValue('--copylc-library-card-columns'), 10);
  const preferredMinimum = Number.parseFloat(style.getPropertyValue('--copylc-library-card-preferred-min-width'));
  const minimumPair = Number.parseFloat(style.getPropertyValue('--copylc-library-card-min-pair-width'));
  const available = list.clientWidth;
  const fittingColumns = Math.floor((available + gap) / (preferredMinimum + gap));
  const columns = Math.min(maxColumns, Math.max(available >= minimumPair * 2 + gap ? 2 : 1, fittingColumns));
  list.style.gridTemplateColumns = `repeat(${columns}, minmax(0, var(--copylc-library-card-max-width)))`;
  if (columns === 1 && available < maximum) {
    const content = list.closest<HTMLElement>('.copylc-library-content');
    const inset = Number.parseFloat(getComputedStyle(content).paddingInlineStart);
    content.style.setProperty('--copylc-library-content-inset', `${Math.max(0, inset - (maximum - available) / 2)}px`);
  }
  fitCardContents(cards);
  return true;
}

export function initializeLibraryCards(library: HTMLElement) {
  const select = library.querySelector<HTMLSelectElement>('[data-copylc-library-view]');
  const dialog = document.querySelector<HTMLDialogElement>('[data-copylc-library-preview]');
  if (!select || !dialog) return;
  const controller = new AbortController();
  const { signal } = controller;
  const body = dialog.querySelector<HTMLElement>('.copylc-library-preview__body');
  const template = dialog.querySelector('template');
  let trigger: HTMLButtonElement;
  let animation: Animation;
  let fieldAnimations: Animation[] = [];
  let details: AbortController;
  let closing = false;
  let frame = 0;
  try {
    select.value = localStorage.getItem(viewStorageKey) === 'cards' ? 'cards' : 'detailed';
  } catch {}
  const update = () => {
    library.dataset.copylcLibraryView = select.value;
    try { localStorage.setItem(viewStorageKey, select.value); } catch {}
    library.dispatchEvent(new Event('copylc:library-view'));
  };
  update();
  select.addEventListener('change', update, { signal });
  const options = () => {
    const style = getComputedStyle(dialog);
    return { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0
      : Number.parseFloat(style.getPropertyValue('--copylc-choice-duration')) || 0,
    easing: style.getPropertyValue('--copylc-choice-easing').trim() || 'linear' };
  };
  const closePreview = () => {
    if (closing || !dialog.open) return;
    closing = true;
    details?.abort();
    animation?.cancel();
    for (const field of fieldAnimations) field.cancel();
    const settings = options();
    if (!settings.duration) {
      dialog.close();
      return;
    }
    animation = dialog.animate([{ transform: 'scale(1)' }, { transform: 'scale(.96)' }], settings);
    animation.finished.then(() => dialog.close()).catch(() => {});
  };
  library.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-copylc-card-preview]');
    if (!button) return;
    trigger = button;
    const source = button.closest<HTMLElement>('.copylc-library-card');
    const from = source.getBoundingClientRect();
    const settings = options();
    const sharedFields = settings.duration ? previewSharedFields.map(([originalSelector, previewSelector]) => {
      const original = source.querySelector(originalSelector);
      return { previewSelector, bounds: original.getBoundingClientRect(), fontSize: Number.parseFloat(getComputedStyle(original).fontSize) };
    }) : [];
    const card = source.cloneNode(true) as HTMLElement;
    card.querySelector('.star-form')?.remove();
    card.style.removeProperty('--copylc-card-padding-inline');
    card.style.removeProperty('--copylc-card-padding-block');
    card.style.removeProperty('--copylc-card-row-gap');
    const title = card.querySelector<HTMLElement>('.copylc-card-title');
    title.style.removeProperty('-webkit-line-clamp');
    title.style.removeProperty('line-clamp');
    for (const score of card.querySelectorAll<HTMLButtonElement>('[data-copylc-card-preview]')) {
      const text = document.createElement('span');
      text.className = score.className;
      text.append(...score.childNodes);
      score.replaceWith(text);
    }
    details = new AbortController();
    populateLibraryPreview(card, template, button.dataset.recordUrl, details.signal);
    const mount = source.closest<HTMLElement>('[data-copylc-cover-key]');
    if (mount) mountLibraryCover(card, 'preview', mount, details.signal);
    body.replaceChildren(card);
    closing = false;
    dialog.showModal();
    fitTags(card.querySelector('.copylc-card-tags'));
    const to = dialog.getBoundingClientRect();
    const horizontal = from.left + from.width / 2 - to.left - to.width / 2;
    const vertical = from.top + from.height / 2 - to.top - to.height / 2;
    const scaleX = from.width / to.width;
    const scaleY = from.height / to.height;
    animation?.cancel();
    const fieldFrames = sharedFields.map(({ previewSelector, bounds, fontSize }) => {
      const field = card.querySelector<HTMLElement>(previewSelector);
      const target = field.getBoundingClientRect();
      const fontRatio = fontSize / Number.parseFloat(getComputedStyle(field).fontSize);
      const offsetX = (bounds.left - from.left) / scaleX - (target.left - to.left);
      const offsetY = (bounds.top - from.top) / scaleY - (target.top - to.top);
      return { field, transform: `translate(${offsetX}px, ${offsetY}px) scale(${fontRatio / scaleX}, ${fontRatio / scaleY})` };
    });
    fieldAnimations = fieldFrames.map(({ field, transform }) => field.animate([
      { transform, transformOrigin: 'top left' },
      { transform: 'none', transformOrigin: 'top left' },
    ], settings));
    animation = dialog.animate([
      { transform: `translate(${horizontal}px, ${vertical}px) scale(${scaleX}, ${scaleY})` },
      { transform: 'translate(0, 0) scale(1)' },
    ], settings);
  }, { signal });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closePreview();
  }, { signal });
  dialog.addEventListener('close', () => {
    details?.abort();
    animation?.cancel();
    fieldAnimations = [];
    body.replaceChildren();
    closing = false;
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  }, { signal });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target === body
      || (event.target as Element).matches('.copylc-library-card, .copylc-preview-heading, .copylc-preview-results, .copylc-preview-lower')) {
      closePreview();
    }
  }, { signal });
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const tags = body.querySelector<HTMLElement>('.copylc-card-tags');
      if (tags) fitTags(tags);
    });
  });
  resize.observe(body);
  window.addEventListener('pagehide', () => {
    controller.abort();
    details?.abort();
    resize.disconnect();
    cancelAnimationFrame(frame);
    animation?.cancel();
    if (dialog.open) dialog.close();
  }, { once: true });
}
