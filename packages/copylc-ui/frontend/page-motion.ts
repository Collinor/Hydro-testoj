import { pageLayoutRecoveryDelay, prepareCircularPageTransition } from './page-transition';

function componentElements() {
  const main = document.querySelector<HTMLElement>('#copylc-main, #panel > .main');
  if (!main) return [];
  const selector = '.section, .copylc-pane, .copylc-profile__sidebar, .copylc-discussions, .copylc-problem-description,'
    + ' .copylc-feature, .copylc-library-item, .copylc-library-list-head, .pager, .copylc-feed__heading,'
    + ' .copylc-aside-note, .copylc-library__toolbar';
  const elements = [...main.querySelectorAll<HTMLElement>(selector)];
  const selected = elements.filter((element) => !element.parentElement.closest(selector));
  selected.push(...[...main.children].filter((element) => element instanceof HTMLElement
    && !element.matches('script, style, dialog')
    && !selected.some((component) => element.contains(component))) as HTMLElement[]);
  return selected;
}

function components() {
  return componentElements().filter((element) => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden')
    .map((element) => ({ element, bounds: element.getBoundingClientRect() }))
    .filter(({ bounds }) => bounds.bottom > 0 && bounds.top < innerHeight && bounds.right > 0 && bounds.left < innerWidth)
    .sort((first, second) => first.bounds.top - second.bounds.top || first.bounds.left - second.bounds.left);
}

function timing(durationProperty = '--copylc-workspace-duration') {
  const style = getComputedStyle(document.documentElement);
  const value = style.getPropertyValue(durationProperty).trim();
  return { duration: Number.parseFloat(value) * (value.endsWith('ms') ? 1 : 1000) || 0,
    easing: style.getPropertyValue('--copylc-choice-easing').trim() };
}

function delays(items: ReturnType<typeof components>, duration: number) {
  const rows = [...new Set(items.map(({ bounds }) => Math.round(bounds.top)))];
  const step = Math.min(duration / 6, duration / Math.max(1, rows.length - 1));
  return items.map(({ bounds }) => rows.indexOf(Math.round(bounds.top)) * step);
}

export function preparePageMotion() {
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  root.dataset.copylcPageMotion = '';
  const pending = new Map<HTMLElement, DOMRect | undefined>();
  const revealed = new WeakSet<HTMLElement>();
  const animations = new Map<HTMLElement, Animation>();
  const leaving = new Map<HTMLElement, Animation>();
  const cancelExit = () => {
    for (const animation of leaving.values()) animation.cancel();
    leaving.clear();
  };
  let frame = 0;
  let stopped = false;
  let observedMain: HTMLElement;
  let observer: MutationObserver;
  const release = (element: HTMLElement) => {
    pending.delete(element);
    delete element.dataset.copylcMotion;
  };
  const scan = () => {
    const selected = new Set(componentElements());
    for (const element of pending.keys()) {
      if (!selected.has(element)) {
        release(element);
        revealed.delete(element);
      }
    }
    for (const element of selected) {
      if (revealed.has(element)) continue;
      revealed.add(element);
      if (reduced.matches || root.hasAttribute('data-copylc-page-circle')) continue;
      pending.set(element, undefined);
      element.dataset.copylcMotion = 'pending';
    }
  };
  const animate = (element: HTMLElement, options = timing()) => {
    if (leaving.size || root.hasAttribute('data-copylc-page-enter-wait') || root.hasAttribute('data-copylc-page-circle')
      || reduced.matches || element.contains(document.activeElement)) return;
    if (!options.duration || !options.easing) return;
    animations.get(element)?.cancel();
    const animation = element.animate([{ opacity: 0 }, { opacity: 1 }], { ...options, fill: 'backwards' });
    animations.set(element, animation);
    animation.finished.catch(() => {}).finally(() => {
      if (animations.get(element) === animation) animations.delete(element);
    });
  };
  const closed = (element: HTMLElement) => {
    if (document.readyState !== 'loading') return true;
    for (let current = element; current && !current.matches('#copylc-main, #panel > .main'); current = current.parentElement) {
      if (current.nextSibling) return true;
    }
    return false;
  };
  const flush = () => {
    frame = 0;
    if (stopped || root.hasAttribute('data-copylc-page-enter-wait')) return;
    const options = timing();
    if (!options.duration || !options.easing) return;
    const main = document.querySelector<HTMLElement>('#copylc-main, #panel > .main');
    if (main && main !== observedMain) {
      observer.disconnect();
      observer.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-copylc-motion-layout'] });
      observedMain = main;
    }
    scan();
    let settling = false;
    const ready: { element: HTMLElement, top: number }[] = [];
    for (const [element, previous] of pending) {
      if (!element.isConnected || reduced.matches || element.contains(document.activeElement)) {
        release(element);
        continue;
      }
      if (!closed(element) || element.closest('[data-copylc-motion-layout="pending"]')
        || element.querySelector('[data-copylc-motion-layout="pending"]')) continue;
      if (!element.getClientRects().length || getComputedStyle(element).visibility === 'hidden') {
        release(element);
        continue;
      }
      const bounds = element.getBoundingClientRect();
      if (previous && previous.x === bounds.x && previous.y === bounds.y && previous.width === bounds.width && previous.height === bounds.height) {
        ready.push({ element, top: bounds.top });
      } else {
        pending.set(element, bounds);
        settling = true;
      }
    }
    ready.sort((first, second) => first.top - second.top);
    for (const { element } of ready) {
      release(element);
      animate(element, options);
    }
    if (pending.size) root.dataset.copylcPagePhase = 'components';
    else delete root.dataset.copylcPagePhase;
    if (settling) frame = requestAnimationFrame(flush);
  };
  function schedule() { if (!stopped) frame ||= requestAnimationFrame(flush); }
  observer = new MutationObserver(() => {
    scan();
    schedule();
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-copylc-motion-layout'] });
  const update = (event: CustomEvent<HTMLElement>) => {
    const element = event.detail;
    if (!element?.isConnected || element.closest('[data-copylc-motion="pending"]')) return;
    animate(element);
  };
  const focus = (event: FocusEvent) => {
    for (const element of pending.keys()) if (element.contains(event.target as Node)) release(element);
    for (const [element, animation] of animations) {
      if (element.contains(event.target as Node)) {
        animation.cancel();
        animations.delete(element);
      }
    }
  };
  const finish = () => {
    for (const element of pending.keys()) release(element);
    for (const animation of animations.values()) animation.cancel();
    animations.clear();
    delete root.dataset.copylcPagePhase;
  };
  const circularTransition = prepareCircularPageTransition(reduced, finish);
  const fallback = window.setTimeout(() => {
    for (const element of root.querySelectorAll<HTMLElement>('[data-copylc-motion-layout="pending"]')) {
      element.dataset.copylcMotionLayout = 'ready';
    }
    schedule();
  }, pageLayoutRecoveryDelay);
  document.addEventListener('DOMContentLoaded', () => {
    scan();
    schedule();
  }, { once: true });
  document.addEventListener('load', schedule, true);
  document.addEventListener('focusin', focus);
  window.addEventListener('copylc-page-scan', schedule);
  window.addEventListener('copylc-component-update', update);
  const motionPreferenceChanged = () => {
    finish();
    cancelExit();
  };
  reduced.addEventListener('change', motionPreferenceChanged);
  window.addEventListener('pagehide', () => {
    stopped = true;
    cancelAnimationFrame(frame);
    clearTimeout(fallback);
    observer.disconnect();
    finish();
    document.removeEventListener('focusin', focus);
    document.removeEventListener('load', schedule, true);
    window.removeEventListener('copylc-page-scan', schedule);
    window.removeEventListener('copylc-component-update', update);
    reduced.removeEventListener('change', motionPreferenceChanged);
  }, { once: true });
  scan();
  schedule();
  window.navigation?.addEventListener('navigate', (event) => {
    cancelExit();
    if (!event.sourceElement || event.destination.sameDocument || event.downloadRequest !== null
      || new URL(event.destination.url).origin !== location.origin || reduced.matches || circularTransition()) return;
    const options = timing('--copylc-choice-duration');
    if (!options.duration || !options.easing) return;
    const items = components();
    const stagger = delays(items, options.duration);
    const opacities = items.map(({ element }) => Number(getComputedStyle(element).opacity));
    items.forEach(({ element }, index) => {
      animations.get(element)?.cancel();
      const animation = element.animate([{ opacity: opacities[index] }, { opacity: 0 }], { ...options, delay: stagger[index], fill: 'both' });
      leaving.set(element, animation);
    });
    event.signal.addEventListener('abort', cancelExit, { once: true });
  });
  window.addEventListener('pagereveal', (event: PageRevealEvent) => {
    let rules = '';
    try {
      rules = sessionStorage.getItem('copylc-ui/page-exit') || '';
      sessionStorage.removeItem('copylc-ui/page-exit');
    } catch {}
    if (!event.viewTransition || circularTransition()) return;
    root.dataset.copylcPageSwap = '';
    if (rules && !reduced.matches) root.dataset.copylcPageEnterWait = '';
    const sheet = document.createElement('style');
    sheet.dataset.copylcPageExit = '';
    sheet.textContent = rules;
    document.head.appendChild(sheet);
    event.viewTransition.finished.finally(() => {
      sheet.remove();
      delete root.dataset.copylcPageSwap;
      delete root.dataset.copylcPageEnterWait;
      schedule();
    }).catch(() => {});
  });
  window.addEventListener('pageswap', (event: PageSwapEvent) => {
    finish();
    if (!event.viewTransition || reduced.matches || circularTransition()) return;
    const items = components();
    const options = timing('--copylc-choice-duration');
    const stagger = delays(items, options.duration);
    const sheet = document.createElement('style');
    sheet.dataset.copylcPageExit = '';
    sheet.textContent = items.flatMap(({ element }, index) => {
      const name = `copylc-page-part-${index}`;
      const activeExit = leaving.get(element);
      const elapsed = Number(activeExit?.currentTime) || 0;
      const delay = Math.max(0, (activeExit?.effect.getTiming().delay ?? stagger[index]) - elapsed);
      const duration = activeExit ? Math.max(0, Number(activeExit.effect.getComputedTiming().endTime) - elapsed - delay) : options.duration;
      if (!duration) return [];
      element.style.viewTransitionName = name;
      return `::view-transition-group(${name}) { animation: none; }
        ::view-transition-old(${name}) { animation: copylc-page-fade-out ${duration}ms ${options.easing} ${delay}ms both; }
        ::view-transition-new(${name}) { animation: none; }`;
    }).join('\n');
    try { sessionStorage.setItem('copylc-ui/page-exit', sheet.textContent); } catch {}
    document.head.appendChild(sheet);
    root.dataset.copylcPageSwap = '';
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    cancelExit();
    delete root.dataset.copylcPagePhase;
    delete root.dataset.copylcPageSwap;
    document.querySelector('[data-copylc-page-exit]')?.remove();
    for (const element of document.querySelectorAll<HTMLElement>('[style*="copylc-page-part-"]')) {
      element.style.removeProperty('view-transition-name');
    }
  });
}

export function initializePageMotion() {
  window.dispatchEvent(new Event('copylc-page-scan'));
}

export function revealPageUpdate(element: HTMLElement) {
  window.dispatchEvent(new CustomEvent('copylc-component-update', { detail: element }));
}
