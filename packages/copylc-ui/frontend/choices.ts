import { $ } from '@hydrooj/ui-default';

interface HydroTab {
  currentIndex: number;
  isAnimating: boolean;
  hasMemo: boolean;
  switchToTab: (index: number) => Promise<void>;
}

function motion(element: HTMLElement) {
  const style = getComputedStyle(element);
  return {
    duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : Number.parseFloat(style.getPropertyValue('--copylc-choice-duration')),
    easing: style.getPropertyValue('--copylc-choice-easing').trim(),
    distance: style.getPropertyValue('--copylc-choice-distance').trim(),
  };
}

function indicator(header: HTMLElement, selected: () => HTMLElement | undefined) {
  const marker = document.createElement(header.tagName === 'UL' || header.tagName === 'OL' ? 'li' : 'span');
  marker.className = 'copylc-choice-indicator';
  marker.setAttribute('aria-hidden', 'true');
  header.classList.add('copylc-choice-header');
  header.appendChild(marker);
  let animation: Animation;
  let initialized = false;
  const update = (animate = true) => {
    const tab = selected();
    if (!tab || !tab.getClientRects().length) {
      marker.hidden = true;
      return;
    }
    const before = getComputedStyle(marker);
    const previous = { transform: before.transform, width: before.width, height: before.height };
    const bounds = tab.getBoundingClientRect();
    const container = header.getBoundingClientRect();
    const left = bounds.left - container.left - header.clientLeft + header.scrollLeft;
    const top = bounds.top - container.top - header.clientTop + header.scrollTop;
    const next = {
      transform: `translate(${left}px, ${top}px)`,
      width: `${bounds.width}px`, height: `${bounds.height}px`,
    };
    animation?.cancel();
    marker.hidden = false;
    Object.assign(marker.style, next);
    const options = motion(header);
    if (animate && initialized && options.duration) animation = marker.animate([previous, next], options);
    initialized = true;
  };
  update(false);
  return {
    update,
    dispose: () => {
      animation?.cancel();
      marker.remove();
      header.classList.remove('copylc-choice-header');
    },
  };
}

function tabGroup(header: HTMLElement, content: HTMLElement, instance: HydroTab, group: number) {
  const tabs = [...header.querySelectorAll<HTMLElement>('[data-tab-index]')];
  const panels = [...content.children] as HTMLElement[];
  if (!tabs.length || panels.length !== tabs.length) return null;
  const original = instance.switchToTab;
  const animations = new Set<Animation>();
  let disposed = false;
  let sequence = 0;
  let frame = 0;
  let targetHeight = 0;
  const cancel = () => {
    for (const animation of animations) animation.cancel();
    animations.clear();
    for (const panel of panels) panel.classList.remove('copylc-tab-exit');
    content.classList.remove('copylc-tab-changing');
    content.style.height = '';
  };
  const sync = () => {
    tabs.forEach((tab, index) => {
      const active = index === instance.currentIndex;
      tab.classList.toggle('selected', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panels[index].classList.toggle('active', active);
      panels[index].setAttribute('aria-hidden', String(!active));
      panels[index].inert = !active;
    });
  };
  header.setAttribute('role', 'tablist');
  tabs.forEach((tab, index) => {
    tab.id = `copylc-choice-${group}-tab-${index}`;
    tab.setAttribute('role', 'tab');
    panels[index].id = `copylc-choice-${group}-panel-${index}`;
    panels[index].setAttribute('role', 'tabpanel');
    panels[index].setAttribute('aria-labelledby', tab.id);
    panels[index].tabIndex = 0;
    tab.setAttribute('aria-controls', panels[index].id);
  });
  sync();
  content.classList.add('copylc-tab-content');
  const marker = indicator(header, () => tabs[instance.currentIndex]);
  const animate = (element: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
    const animation = element.animate(keyframes, options);
    animations.add(animation);
    return animation.finished.catch(() => {}).finally(() => animations.delete(animation));
  };
  instance.switchToTab = async (index) => {
    if (disposed || !Number.isInteger(index) || !panels[index] || index === instance.currentIndex) return;
    const current = panels[instance.currentIndex];
    const next = panels[index];
    const height = content.getBoundingClientRect().height;
    const previous = { opacity: getComputedStyle(current).opacity, transform: getComputedStyle(current).transform };
    const turn = ++sequence;
    cancel();
    instance.currentIndex = index;
    instance.isAnimating = false;
    if (current.contains(document.activeElement)) tabs[index].focus({ preventScroll: true });
    sync();
    marker.update();
    if (instance.hasMemo) location.hash = `#tab-${index}`;
    $(next).trigger('vjContentShow');
    const options = motion(content);
    if (!options.duration) return;
    targetHeight = next.getBoundingClientRect().height;
    current.classList.add('copylc-tab-exit');
    content.classList.add('copylc-tab-changing');
    content.style.height = `${targetHeight}px`;
    await Promise.all([
      animate(content, [{ height: `${height}px` }, { height: `${targetHeight}px` }], options),
      animate(current, [previous, { opacity: 0, transform: `translateY(${options.distance})` }], options),
      animate(next, [{ opacity: 0, transform: `translateY(calc(-1 * ${options.distance}))` }, { opacity: 1, transform: 'translateY(0)' }], options),
    ]);
    if (turn === sequence) cancel();
  };
  const keyboard = (event: KeyboardEvent) => {
    const tab = (event.target as Element).closest<HTMLElement>('[data-tab-index]');
    const index = tabs.indexOf(tab);
    if (index < 0) return;
    const steps = { ArrowLeft: -1, ArrowRight: 1 };
    let next: number;
    if (event.key in steps) next = (index + steps[event.key] + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else if (event.key === 'Enter' || event.key === ' ') next = index;
    else return;
    event.preventDefault();
    tabs[next].focus({ preventScroll: true });
    tabs[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    void instance.switchToTab(next);
  };
  const resize = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      marker.update(false);
      if (content.classList.contains('copylc-tab-changing')
        && Math.abs(panels[instance.currentIndex].getBoundingClientRect().height - targetHeight) > 1) {
        sequence++;
        cancel();
      }
    });
  };
  const observer = new ResizeObserver(resize);
  observer.observe(header);
  for (const panel of panels) observer.observe(panel);
  header.addEventListener('keydown', keyboard);
  return () => {
    disposed = true;
    sequence++;
    cancel();
    cancelAnimationFrame(frame);
    observer.disconnect();
    header.removeEventListener('keydown', keyboard);
    instance.switchToTab = original;
    marker.dispose();
  };
}

function linkGroup(header: HTMLElement, group: number) {
  const selected = () => [...header.querySelectorAll<HTMLElement>('.tab--active, a[aria-current], .copylc-topic--active, .menu__link.active')]
    .find((element) => !header.matches('.menu') || element.closest('.menu') === header);
  if (!selected()) return null;
  const marker = indicator(header, selected);
  const update = () => {
    marker.update();
    if (header.classList.contains('section__tab-header')) {
      header.setAttribute('role', 'tablist');
      for (const tab of header.querySelectorAll<HTMLElement>('[data-lang]')) {
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', String(tab === selected()));
        tab.tabIndex = tab === selected() ? 0 : -1;
      }
    }
  };
  update();
  header.querySelector<HTMLElement>('.copylc-choice-indicator').style.viewTransitionName = `copylc-choice-${group}`;
  const changes = new MutationObserver(update);
  changes.observe(header, { subtree: true, attributes: true, attributeFilter: ['class', 'aria-current'] });
  let frame = 0;
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => marker.update(false));
  });
  resize.observe(header);
  for (const child of header.children) if (child !== header.lastElementChild) resize.observe(child);
  const keyboard = (event: KeyboardEvent) => {
    const tabs = [...header.querySelectorAll<HTMLElement>('[data-lang]')];
    const index = tabs.indexOf(event.target as HTMLElement);
    if (index < 0) return;
    const steps = { ArrowLeft: -1, ArrowRight: 1 };
    let next: number;
    if (event.key in steps) next = (index + steps[event.key] + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else if (event.key === 'Enter' || event.key === ' ') next = index;
    else return;
    event.preventDefault();
    tabs[next].focus({ preventScroll: true });
    tabs[next].click();
  };
  const editor = header.closest('.section__tab-container')?.nextElementSibling as HTMLElement | undefined;
  const editorContent = editor?.querySelector('textarea[data-editor]') ? editor : null;
  editorContent?.classList.add('copylc-choice-editor');
  let transition: ViewTransition;
  let replaying = false;
  const editorSwitch = (event: MouseEvent) => {
    const tab = (event.target as Element).closest<HTMLElement>('[data-lang]');
    if (!editorContent || !tab || tab === selected() || replaying || !document.startViewTransition || !motion(header).duration) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    transition?.skipTransition();
    transition = document.startViewTransition(() => {
      if (!header.isConnected) return;
      replaying = true;
      try {
        tab.click();
      } finally {
        replaying = false;
      }
    });
    void transition.ready.catch(() => {});
  };
  header.addEventListener('keydown', keyboard);
  header.addEventListener('click', editorSwitch, true);
  return () => {
    changes.disconnect();
    resize.disconnect();
    cancelAnimationFrame(frame);
    marker.dispose();
    header.removeEventListener('keydown', keyboard);
    header.removeEventListener('click', editorSwitch, true);
    transition?.skipTransition();
    editorContent?.classList.remove('copylc-choice-editor');
  };
}

export function initializeChoices() {
  if (!$) return;
  const groups = new Map<HTMLElement, () => void>();
  let group = 0;
  const refresh = () => {
    for (const [container, dispose] of groups) {
      if (!container.isConnected) {
        dispose();
        groups.delete(container);
      }
    }
    for (const container of document.querySelectorAll<HTMLElement>('.section__tab-container')) {
      if (groups.has(container)) continue;
      const header = container.querySelector<HTMLElement>('.section__tab-header');
      const content = container.querySelector<HTMLElement>('.section__tab-content');
      const instance = $(container).data('vjTabInstance') as HydroTab | undefined;
      if (header && content && instance) {
        const dispose = tabGroup(header, content, instance, group++);
        if (dispose) groups.set(container, dispose);
      }
    }
    for (const header of document.querySelectorAll<HTMLElement>('.section__tab-header, .copylc-description-tabs, .copylc-topics, .menu')) {
      if (groups.has(header) || header.classList.contains('copylc-choice-header')) continue;
      const dispose = linkGroup(header, group++);
      if (dispose) groups.set(header, dispose);
    }
  };
  refresh();
  $(document).on('vjContentNew.copylcChoices', refresh);
  const description = '[data-fragment-id="problem-description"]';
  let restoreFocus = '';
  $(document).on('vjContentRemove.copylcChoices', description, (event) => {
    const focused = document.activeElement;
    if (!focused || !event.currentTarget.contains(focused)) return;
    if (focused.matches('.copylc-problem-languages [data-lang]')) restoreFocus = '.copylc-problem-languages .tab--active';
    if (focused.matches('.statement-file-tab')) restoreFocus = '.statement-file-tab.tab--active';
  });
  $(document).on('vjContentNew.copylcChoices', description, (event) => {
    if (!restoreFocus) return;
    const fragment: HTMLElement = event.currentTarget;
    fragment.querySelector<HTMLElement>(restoreFocus)?.focus({ preventScroll: true });
    restoreFocus = '';
  });
  window.addEventListener('pagehide', () => {
    $(document).off('.copylcChoices');
    for (const dispose of groups.values()) dispose();
    groups.clear();
  }, { once: true });
}
