import { fitLibraryCards } from './library-cards';

function fitLibraryFeatures(strip: HTMLElement) {
  if (!strip) return;
  const cards = [...strip.children] as HTMLElement[];
  if (!cards.length) return;
  const measured = cards.map((card) => {
    const labels = [...card.querySelectorAll<HTMLElement>(':scope > :is(strong, span)')];
    return { card, labels };
  });
  for (const { labels } of measured) for (const label of labels) label.style.removeProperty('font-size');
  const sizes = measured.map(({ card, labels }) => {
    const text = labels.map((label) => {
      const range = document.createRange();
      range.selectNodeContents(label);
      return { label, width: range.getBoundingClientRect().width, font: Number.parseFloat(getComputedStyle(label).fontSize) };
    });
    const style = getComputedStyle(card);
    const extra = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight)
      + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.borderRightWidth);
    return { card, text, extra };
  });
  const gap = Number.parseFloat(getComputedStyle(strip).columnGap) || 0;
  const fullWidth = (strip.clientWidth - gap * (cards.length - 1)) / cards.length;
  const fits = sizes.every(({ text, extra }) => text.every(({ width }) => width + extra <= fullWidth));
  strip.style.gridTemplateColumns = `repeat(${fits ? cards.length : Math.ceil(cards.length / 2)}, minmax(0, 1fr))`;
  for (const { card, text, extra } of sizes) {
    const available = Math.max(0, card.getBoundingClientRect().width - extra);
    for (const { label, width, font } of text) {
      if (width > available) label.style.fontSize = `${font * available / width}px`;
    }
  }
}

function fitCategoryGrid(grid: HTMLElement, height: number) {
  const items = [...grid.children] as HTMLElement[];
  if (!items.length || !grid.getClientRects().length) return;
  const style = getComputedStyle(grid);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const available = grid.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
  if (available <= 0) return;
  const labels = items.map((item) => item.matches('details') ? item.querySelector<HTMLElement>('summary') : item);
  for (const label of labels) label.style.removeProperty('font-size');
  const sizes = labels.map((label) => {
    const labelStyle = getComputedStyle(label);
    const range = document.createRange();
    range.selectNodeContents(label);
    const text = range.getBoundingClientRect().width;
    const extra = Number.parseFloat(labelStyle.paddingLeft) + Number.parseFloat(labelStyle.paddingRight)
      + Number.parseFloat(labelStyle.borderLeftWidth) + Number.parseFloat(labelStyle.borderRightWidth)
      + (label.matches('summary') ? Number.parseFloat(labelStyle.fontSize) : 0);
    return { text, extra, font: Number.parseFloat(labelStyle.fontSize), height: label.offsetHeight };
  });
  const measure = (columns: number) => {
    const unit = (available - gap * (columns - 1)) / columns;
    const spans = sizes.map((size) => Math.min(columns, Math.max(1, Math.ceil((size.text + size.extra + gap) / (unit + gap)))));
    const rows: number[] = [];
    for (const span of spans) {
      const row = rows.findIndex((filled) => filled + span <= columns);
      if (row < 0) rows.push(span);
      else rows[row] += span;
    }
    return { columns, spans, unit, height: rows.length * Math.max(...sizes.map((size) => size.height)) + (rows.length - 1) * gap };
  };
  let layout = measure(2);
  for (const columns of [3, 4]) {
    const next = measure(columns);
    if (layout.height > height && next.height < layout.height && next.unit >= Math.max(...sizes.map((size) => size.height))) layout = next;
  }
  grid.style.gridTemplateColumns = `repeat(${layout.columns}, minmax(0, 1fr))`;
  items.forEach((item, index) => {
    const span = layout.spans[index];
    item.style.gridColumn = `span ${span}`;
    const width = span * layout.unit + (span - 1) * gap;
    const size = sizes[index];
    if (size.text + size.extra > width) labels[index].style.fontSize = `${size.font * Math.max(0, width - size.extra) / size.text}px`;
  });
}

function fitLibraryTools(rail: HTMLElement) {
  if (!rail) return;
  const focused = document.activeElement;
  rail.removeAttribute('data-copylc-tools-omit');
  rail.inert = false;
  if (rail.closest('dialog') || !rail.getClientRects().length || getComputedStyle(rail).position !== 'fixed') return;
  const fits = () => rail.scrollHeight <= rail.clientHeight + 1;
  if (fits()) return;
  for (const stage of ['calendar', 'lucky', 'all']) {
    rail.dataset.copylcToolsOmit = stage;
    if (stage === 'all') rail.inert = true;
    if (fits() || stage === 'all') break;
  }
  if (focused instanceof HTMLElement && rail.contains(focused)
    && (rail.inert || !focused.getClientRects().length)) {
    document.querySelector<HTMLInputElement>('#searchForm input[type="search"]')?.focus({ preventScroll: true });
  }
}

export function initializeLibraryLayout(library: HTMLElement, dialog: HTMLDialogElement) {
  const categories = library.querySelector<HTMLElement>('[data-copylc-library-categories]');
  const panels = [...library.querySelectorAll<HTMLElement>('[data-copylc-library-panel]')];
  const tools = library.querySelector<HTMLElement>('[data-copylc-library-panel="tools"] > .copylc-library__sticky');
  const features = library.querySelector<HTMLElement>('.copylc-feature-strip');
  const content = library.querySelector<HTMLElement>('.copylc-library-content');
  const listSelector = '[data-fragment-id="problem_list"]';
  const groups = [...categories.querySelectorAll<HTMLDetailsElement>('details')];
  const controller = new AbortController();
  const { signal } = controller;
  const revealed = new WeakSet<HTMLElement>();
  const animations = new Set<Animation>();
  const revealItems = () => {
    const items = [...library.querySelectorAll<HTMLElement>('.copylc-library-item')].filter((item) => !revealed.has(item));
    const style = getComputedStyle(library);
    const duration = Number.parseFloat(style.getPropertyValue('--copylc-choice-duration')) || 0;
    const step = Math.min(duration / 3, duration * 3 / Math.max(1, items.length - 1));
    items.forEach((item, index) => {
      revealed.add(item);
      if (document.documentElement.hasAttribute('data-copylc-page-motion')
        || matchMedia('(prefers-reduced-motion: reduce)').matches || !duration) return;
      const animation = item.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration, delay: index * step, easing: style.getPropertyValue('--copylc-choice-easing').trim(), fill: 'backwards',
      });
      animations.add(animation);
      animation.finished.finally(() => animations.delete(animation)).catch(() => {});
    });
  };
  let frame = 0;
  const positionBubble = (group: HTMLDetailsElement) => {
    const bubble = group.querySelector<HTMLElement>('.copylc-library-category-bubble');
    if (!bubble.matches(':popover-open')) return;
    const trigger = group.querySelector('summary');
    const anchor = trigger.getBoundingClientRect();
    const margin = Number.parseFloat(getComputedStyle(bubble).fontSize);
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const width = viewport?.width || innerWidth;
    const height = viewport?.height || innerHeight;
    bubble.style.width = 'max-content';
    bubble.style.maxWidth = `${Math.max(0, Math.min(categories.clientWidth, width - margin * 2))}px`;
    bubble.style.maxHeight = `${Math.max(0, height - margin * 2)}px`;
    const links = [...bubble.querySelectorAll<HTMLElement>('a')];
    for (const link of links) link.style.removeProperty('font-size');
    const scale = Number.parseFloat(getComputedStyle(bubble).scale) || 1;
    const sizes = links.map((link) => {
      const style = getComputedStyle(link);
      const text = document.createRange();
      text.selectNodeContents(link);
      const labelWidth = text.getBoundingClientRect().width / scale;
      const available = link.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      return { link, labelWidth, available, fontSize: Number.parseFloat(style.fontSize) };
    });
    for (const { link, labelWidth, available, fontSize } of sizes) {
      if (labelWidth > available + 1) link.style.fontSize = `${fontSize * Math.max(1, available) / labelWidth}px`;
    }
    const bubbleLeft = Math.max(left + margin, Math.min(anchor.left, left + width - bubble.offsetWidth - margin));
    const bubbleTop = Math.max(top + margin, Math.min(anchor.bottom + margin / 2, top + height - bubble.offsetHeight - margin));
    bubble.style.left = `${bubbleLeft}px`;
    bubble.style.top = `${bubbleTop}px`;
    bubble.style.transformOrigin = `${Math.max(0, anchor.left + anchor.width / 2 - bubbleLeft)}px ${Math.max(0, anchor.bottom - bubbleTop)}px`;
  };
  const layoutFeatures = () => {
    fitLibraryFeatures(features);
    features?.setAttribute('data-copylc-motion-layout', 'ready');
  };
  const layoutPanels = () => {
    for (const panel of panels) {
      if (!panel.getClientRects().length) {
        panel.removeAttribute('data-copylc-library-fixed');
        continue;
      }
      const bounds = panel.getBoundingClientRect();
      panel.style.setProperty('--copylc-library-panel-left', `${bounds.left}px`);
      panel.style.setProperty('--copylc-library-panel-width', `${bounds.width}px`);
      panel.setAttribute('data-copylc-library-fixed', '');
    }
    const rail = categories.closest<HTMLElement>('.copylc-library__sticky');
    const height = rail ? Number.parseFloat(getComputedStyle(rail).maxHeight) - (rail.scrollHeight - categories.offsetHeight) : innerHeight;
    fitCategoryGrid(categories, Number.isFinite(height) ? height : innerHeight);
    for (const panel of panels) panel.dataset.copylcMotionLayout = 'ready';
    for (const group of groups) positionBubble(group);
  };
  const layoutTools = () => fitLibraryTools(tools);
  const layoutList = () => {
    library.querySelector('[data-copylc-tag-toggle]')?.setAttribute('aria-expanded', String(!library.hasAttribute('data-copylc-tags-hidden')));
    content?.style.removeProperty('--copylc-library-content-inset');
    const markReady = () => {
      library.querySelector<HTMLElement>(listSelector)?.setAttribute('data-copylc-motion-layout', 'ready');
      if (content?.dataset.copylcMotionLayout === 'pending') content.dataset.copylcMotionLayout = 'ready';
    };
    if (fitLibraryCards(library)) {
      revealItems();
      markReady();
      return;
    }
    library.querySelector<HTMLElement>('.copylc-library-items')?.style.removeProperty('grid-template-columns');
    const tables = [...library.querySelectorAll<HTMLTableElement>('.data-table')];
    if (!tables.length) {
      markReady();
      return;
    }
    library.style.removeProperty('--copylc-library-id-width');
    const identifiers = [...library.querySelectorAll<HTMLElement>('.copylc-library-problem > b')];
    if (identifiers.length) {
      const width = Math.max(...identifiers.map((identifier) => identifier.getBoundingClientRect().width));
      library.style.setProperty('--copylc-library-id-width', `${width}px`);
    }
    library.setAttribute('data-copylc-library-measure', '');
    let available = tables[0].parentElement.clientWidth;
    for (const table of tables) {
      table.style.tableLayout = 'auto';
      table.style.width = 'max-content';
      table.style.maxWidth = 'none';
      for (const column of table.querySelectorAll<HTMLElement>('col')) column.style.removeProperty('width');
      for (const label of table.querySelectorAll<HTMLElement>('.copylc-library-heading-label')) label.style.removeProperty('font-size');
    }
    const widths = () => {
      const columns = new Map<string, number>();
      for (const table of tables) {
        for (const cell of table.querySelectorAll<HTMLTableCellElement>('th, td')) {
          if (!cell.getClientRects().length) continue;
          const key = [...cell.classList].find((name) => name.startsWith('col--'));
          if (key) columns.set(key, Math.max(columns.get(key) || 0, cell.getBoundingClientRect().width));
        }
      }
      return columns;
    };
    let columns = new Map<string, number>();
    const total = () => [...columns.values()].reduce((sum, width) => sum + width, 0);
    for (const hidden of [0, 1, 2, 3]) {
      for (const table of tables) table.dataset.copylcLibraryHide = String(hidden);
      columns = widths();
      if (total() <= available + 1) break;
    }
    if (content && total() > available) {
      const inset = Number.parseFloat(getComputedStyle(content).paddingInlineStart);
      content.style.setProperty('--copylc-library-content-inset', `${Math.max(0, inset - (total() - available) / 2)}px`);
      available = tables[0].parentElement.clientWidth;
    }
    for (const selector of ['th.col--difficulty', 'th.col--status', 'th.col--name']) {
      const excess = total() - available;
      if (excess <= 1) break;
      const label = library.querySelector<HTMLElement>(`${selector} .copylc-library-heading-label`);
      if (!label) continue;
      const range = document.createRange();
      range.selectNodeContents(label);
      const width = range.getBoundingClientRect().width;
      if (width > 0) label.style.fontSize = `${Number.parseFloat(getComputedStyle(label).fontSize) * Math.max(1, width - excess) / width}px`;
      columns = widths();
    }
    const remaining = available - [...columns.values()].reduce((sum, width) => sum + width, 0);
    if (columns.has('col--name')) columns.set('col--name', columns.get('col--name') + Math.max(0, remaining));
    for (const table of tables) {
      for (const column of table.querySelectorAll<HTMLElement>('col')) {
        const key = [...column.classList].find((name) => name.startsWith('col--'));
        if (columns.has(key)) column.style.width = `${columns.get(key)}px`;
      }
      table.style.tableLayout = 'fixed';
      table.style.width = '100%';
      table.style.maxWidth = '100%';
    }
    library.removeAttribute('data-copylc-library-measure');
    for (const tag of library.querySelectorAll('[data-copylc-library-tag-overflow]')) {
      tag.removeAttribute('data-copylc-library-tag-overflow');
    }
    const overflow: Element[] = [];
    for (const name of library.querySelectorAll('.copylc-library-name')) {
      const end = name.getBoundingClientRect().right;
      const tags = name.querySelectorAll('.copylc-library-problem-tags > span, .copylc-library-problem-tags .problem__tag');
      for (const tag of tags) {
        if (tag.getBoundingClientRect().right > end) overflow.push(tag);
      }
    }
    for (const tag of overflow) tag.setAttribute('data-copylc-library-tag-overflow', '');
    revealItems();
    markReady();
  };
  const order = [layoutPanels, layoutFeatures, layoutTools, layoutList];
  const dirty = new Set<() => void>();
  const schedule = (...sections: (() => void)[]) => {
    if (signal.aborted) return;
    for (const section of sections) dirty.add(section);
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      for (const section of order) if (dirty.delete(section)) section();
    });
  };
  groups.forEach((group, index) => {
    const bubble = group.querySelector<HTMLElement>('.copylc-library-category-bubble');
    const summary = group.querySelector('summary');
    bubble.id = `copylc-library-category-${index}`;
    summary.setAttribute('aria-controls', bubble.id);
    summary.setAttribute('aria-expanded', 'false');
    group.addEventListener('toggle', () => {
      summary.setAttribute('aria-expanded', String(group.open));
      if (group.open && group.getClientRects().length) {
        for (const other of groups) if (other !== group) other.open = false;
        bubble.showPopover();
        positionBubble(group);
      } else if (bubble.matches(':popover-open')) bubble.hidePopover();
    }, { signal });
    bubble.addEventListener('toggle', () => {
      if (!bubble.matches(':popover-open')) group.open = false;
    }, { signal });
    bubble.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        bubble.hidePopover();
        summary.focus({ preventScroll: true });
      }
    }, { signal });
  });
  const resizePanels = () => schedule(layoutPanels, layoutTools);
  dialog.addEventListener('close', resizePanels, { signal });
  library.addEventListener('copylc:library-view', () => schedule(layoutList), { signal });
  dialog.addEventListener('toggle', resizePanels, { signal });
  window.addEventListener('resize', resizePanels, { signal });
  window.visualViewport?.addEventListener('resize', resizePanels, { signal });
  const inlineSizes = new WeakMap<Element, number>();
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const width = entry.contentRect.width;
      const { target } = entry;
      const previous = inlineSizes.get(target);
      inlineSizes.set(target, width);
      if (previous === undefined || previous === width) continue;
      if (target === features) schedule(layoutFeatures);
      else if (target === content) schedule(layoutList);
      else resizePanels();
    }
  });
  if (features) observer.observe(features);
  if (content) observer.observe(content);
  observer.observe(categories);
  for (const panel of panels) observer.observe(panel);
  const toolsResize = new ResizeObserver(() => schedule(layoutTools));
  if (tools) toolsResize.observe(tools);
  const mutations = new MutationObserver((entries) => {
    for (const entry of entries) {
      const target = entry.target instanceof Element ? entry.target : entry.target.parentElement;
      if (!target) continue;
      if (target.closest('.copylc-library-cover')) continue;
      if (entry.attributeName === 'class') {
        const before = (entry.oldValue || '').split(/\s+/).filter((name) => name && name !== 'visible').join(' ');
        const after = [...target.classList].filter((name) => name !== 'visible').join(' ');
        if (before === after) continue;
      }
      if (features?.contains(target)) schedule(layoutFeatures);
      else if (categories.contains(target)) schedule(layoutPanels);
      else if (target.closest(listSelector) || [...entry.addedNodes].some((node) => node instanceof Element && node.matches(listSelector))) {
        schedule(layoutList);
      } else if (tools?.contains(target)) schedule(layoutTools);
    }
  });
  mutations.observe(library, {
    childList: true, subtree: true, characterData: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'hidden'],
  });
  const root = document.documentElement;
  let navHeight = root.style.getPropertyValue('--copylc-nav-height');
  let editMode = document.body.classList.contains('edit-mode');
  const navigation = new MutationObserver((entries) => {
    const height = root.style.getPropertyValue('--copylc-nav-height');
    const editing = document.body.classList.contains('edit-mode');
    if (height !== navHeight || entries.some((entry) => entry.target === root && entry.attributeName !== 'style')) resizePanels();
    if (editing !== editMode) schedule(layoutList, layoutTools);
    navHeight = height;
    editMode = editing;
  });
  navigation.observe(root, { attributes: true, attributeFilter: ['style', 'data-copylc-nav-edge', 'data-copylc-nav-expanded'] });
  navigation.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  if (document.fonts.status === 'loading') void document.fonts.ready.then(() => schedule(...order));
  schedule(...order);
  window.addEventListener('pagehide', () => {
    controller.abort();
    observer.disconnect();
    toolsResize.disconnect();
    mutations.disconnect();
    navigation.disconnect();
    cancelAnimationFrame(frame);
    for (const animation of animations) animation.cancel();
  }, { once: true });
}
