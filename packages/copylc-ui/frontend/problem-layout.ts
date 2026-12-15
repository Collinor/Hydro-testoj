import { initializeEditorFullscreen } from './editor-fullscreen';

export function initializeProblemLayout() {
  const layout = document.querySelector<HTMLElement>('.copylc-problem-layout');
  const problem = layout?.querySelector<HTMLElement>('.copylc-problem-description');
  const code = layout?.querySelector<HTMLElement>('.scratchpad-container');
  const divider = layout?.querySelector<HTMLElement>('.copylc-pane-divider');
  const sidebar = layout?.querySelector<HTMLElement>('.copylc-problem-actions');
  const menu = sidebar?.querySelector<HTMLElement>('[data-copylc-sticky]');
  if (!layout || !problem || !code || !divider || !sidebar || !menu) return;
  const handles = [...layout.querySelectorAll<HTMLButtonElement>('[data-copylc-pane-drag]')];
  const portrait = window.matchMedia('(max-aspect-ratio: 2/3)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ratioStorageKey = 'copylc-ui/problem-split-ratio';
  let frame = 0;
  let ratio = 0.5;
  try {
    const saved = Number.parseFloat(localStorage.getItem(ratioStorageKey));
    if (Number.isFinite(saved) && saved > 0 && saved < 1) ratio = saved;
  } catch {}
  let swapped = false;
  let active = document.body.classList.contains('mode--scratchpad');
  document.body.classList.toggle('copylc-code-active', active);
  let suppressClick = false;
  let modeSequence = 0;
  const panes = [problem, code];
  const motions = new Map<HTMLElement, Animation>();
  let fullscreen: ReturnType<typeof initializeEditorFullscreen>;
  let drag: {
    pointer: number;
    handle: HTMLElement;
    kind: 'resize' | 'swap';
    start: number;
    ratio: number;
    destination: DOMRect;
    target?: HTMLElement;
  };
  const stopMotion = () => {
    modeSequence++;
    motions.forEach((animation) => animation.cancel());
    motions.clear();
    layout.classList.remove('copylc-mode-changing');
    code.classList.remove('copylc-code-leaving');
    code.inert = false;
    problem.style.removeProperty('transform-origin');
    code.style.removeProperty('transform-origin');
    for (const key of ['left', 'top', 'width', 'height']) code.style.removeProperty(`--copylc-code-${key}`);
  };
  const transition = (change?: () => void, preview = false) => {
    const previous = panes.map((pane) => pane.getBoundingClientRect());
    stopMotion();
    change?.();
    const bounds = panes.map((pane) => pane.getBoundingClientRect());
    const style = getComputedStyle(layout);
    const duration = reducedMotion.matches ? 0 : Number.parseFloat(style.getPropertyValue('--copylc-choice-duration'));
    const easing = style.getPropertyValue('--copylc-choice-easing').trim();
    panes.forEach((pane, index) => {
      const base = bounds[index];
      const target = bounds[preview ? 1 - index : index];
      const transform = (rect: DOMRect) => `translate(${rect.left - base.left}px, ${rect.top - base.top}px)`
        + ` scale(${rect.width / Math.max(1, base.width)}, ${rect.height / Math.max(1, base.height)})`;
      const animation = pane.animate([
        { transform: transform(previous[index]), transformOrigin: 'top left' },
        { transform: transform(target), transformOrigin: 'top left' },
      ], { duration, easing, fill: 'both' });
      motions.set(pane, animation);
      if (!preview) {
        void animation.finished.then(() => {
          if (motions.get(pane) !== animation) return;
          animation.cancel();
          motions.delete(pane);
        }).catch(() => {});
      }
    });
  };
  const applyOrder = () => {
    const first = active && swapped ? code : problem;
    const second = active && swapped ? problem : code;
    layout.insertBefore(first, divider);
    layout.insertBefore(second, sidebar);
    handles.forEach((handle) => handle.setAttribute('aria-pressed', String(swapped)));
  };
  const limits = () => {
    const bounds = layout.getBoundingClientRect();
    const extent = (portrait.matches ? bounds.height : bounds.width) - (portrait.matches ? divider.offsetHeight : divider.offsetWidth);
    const codeHeader = code.querySelector<HTMLElement>('.copylc-pane__bar');
    const actions = code.querySelector<HTMLElement>('[data-copylc-editor-actions]');
    const minimum = portrait.matches
      ? (codeHeader?.offsetHeight || 0) + (actions?.offsetHeight || 0)
        + Number.parseFloat(getComputedStyle(code).lineHeight) * 4
      : [...(codeHeader?.children || [])].reduce((total, element: HTMLElement) => total + element.offsetWidth, 0);
    return { bounds, extent, minimum: Math.min(0.45, minimum / Math.max(1, extent)) };
  };
  const setRatio = (value: number) => {
    const { minimum } = limits();
    ratio = Math.max(minimum, Math.min(1 - minimum, value));
    layout.style.setProperty('--copylc-split-first', `${ratio}fr`);
    layout.style.setProperty('--copylc-split-second', `${1 - ratio}fr`);
    divider.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    divider.setAttribute('aria-valuemin', String(Math.ceil(minimum * 100)));
    divider.setAttribute('aria-valuemax', String(Math.floor((1 - minimum) * 100)));
    divider.setAttribute('aria-orientation', portrait.matches ? 'horizontal' : 'vertical');
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (active && !fullscreen.active) setRatio(ratio);
    });
  };
  const saveRatio = () => {
    try { localStorage.setItem(ratioStorageKey, String(ratio)); } catch {}
  };
  const finish = (commit: boolean) => {
    if (!drag) return;
    const current = drag;
    drag = undefined;
    if (current.kind === 'resize' && !commit) setRatio(current.ratio);
    if (current.kind === 'resize' && commit) saveRatio();
    if (current.kind === 'swap') {
      current.target?.classList.remove('copylc-pane-drop');
      current.handle.removeAttribute('aria-grabbed');
      suppressClick = true;
      if (commit && current.target) {
        swapped = !swapped;
        transition(applyOrder);
        current.handle.focus({ preventScroll: true });
      } else transition();
    }
    document.body.classList.remove('copylc-panes-resizing');
    if (current.handle.hasPointerCapture(current.pointer)) current.handle.releasePointerCapture(current.pointer);
    schedule();
  };
  const pointerDown = (event: PointerEvent) => {
    if (!active || fullscreen.active || event.button !== 0 || drag) return;
    const handle = event.currentTarget as HTMLElement;
    event.preventDefault();
    stopMotion();
    handle.focus({ preventScroll: true });
    suppressClick = false;
    drag = { pointer: event.pointerId, handle, kind: handle === divider ? 'resize' : 'swap',
      start: portrait.matches ? event.clientY : event.clientX, ratio,
      destination: handle.closest('.copylc-problem-description') ? code.getBoundingClientRect() : problem.getBoundingClientRect() };
    handle.setPointerCapture(event.pointerId);
    if (handle === divider) document.body.classList.add('copylc-panes-resizing');
    else handle.setAttribute('aria-grabbed', 'true');
  };
  const pointerMove = (event: PointerEvent) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    if (drag.kind === 'resize') {
      const { extent } = limits();
      setRatio(drag.ratio + ((portrait.matches ? event.clientY : event.clientX) - drag.start) / Math.max(1, extent));
    } else {
      const other = drag.handle.closest('.copylc-problem-description') ? code : problem;
      const bounds = drag.destination;
      const inside = event.clientX >= bounds.left && event.clientX <= bounds.right
        && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
      if (!!drag.target !== inside) transition(undefined, inside);
      drag.target = inside ? other : undefined;
      other.classList.toggle('copylc-pane-drop', inside);
    }
  };
  const pointerUp = (event: PointerEvent) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    if (drag.kind === 'swap' && !drag.target) {
      const distance = Math.abs((portrait.matches ? event.clientY : event.clientX) - drag.start);
      if (distance === 0) {
        drag.target = drag.handle.closest('.copylc-problem-description') ? code : problem;
      }
    }
    finish(true);
  };
  const cancel = () => finish(false);
  fullscreen = initializeEditorFullscreen(code, () => {
    finish(false);
    stopMotion();
  }, schedule);
  for (const handle of [divider, ...handles]) {
    handle.addEventListener('pointerdown', pointerDown);
    handle.addEventListener('pointermove', pointerMove);
    handle.addEventListener('pointerup', pointerUp);
    handle.addEventListener('pointercancel', cancel);
    handle.addEventListener('lostpointercapture', cancel);
  }
  handles.forEach((handle) => handle.addEventListener('click', (event) => {
    if (fullscreen.active) return;
    if (suppressClick && event.detail > 0) {
      suppressClick = false;
      return;
    }
    swapped = !swapped;
    transition(applyOrder);
    handle.focus({ preventScroll: true });
    schedule();
  }));
  divider.addEventListener('keydown', (event) => {
    const decrease = portrait.matches ? 'ArrowUp' : 'ArrowLeft';
    const increase = portrait.matches ? 'ArrowDown' : 'ArrowRight';
    if (![decrease, increase, 'Home', 'End', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    const { minimum } = limits();
    if (event.key === 'Home') setRatio(minimum);
    else if (event.key === 'End') setRatio(1 - minimum);
    else if (event.key === 'Enter') setRatio(0.5);
    else setRatio(ratio + (event.key === increase ? 1 : -1) / 100);
    saveRatio();
  });
  const escape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      finish(false);
    }
  };
  const mode = new MutationObserver(() => {
    const next = document.body.classList.contains('mode--scratchpad');
    if (next === active) return;
    if (!next) fullscreen.exit(false);
    finish(false);
    const previous = panes.map((pane) => pane.getBoundingClientRect());
    const opacity = getComputedStyle(code).opacity;
    stopMotion();
    active = next;
    document.body.classList.toggle('copylc-code-active', active);
    applyOrder();
    if (active) setRatio(ratio);
    const style = getComputedStyle(layout);
    const duration = reducedMotion.matches ? 0 : Number.parseFloat(style.getPropertyValue('--copylc-workspace-duration'));
    if (duration) {
      const sequence = modeSequence;
      const bounds = problem.getBoundingClientRect();
      const origin = portrait.matches ? `center ${swapped ? 'bottom' : 'top'}` : `${swapped ? 'right' : 'left'} center`;
      const problemAnimation = problem.animate([
        { transform: `translate(${previous[0].left - bounds.left}px, ${previous[0].top - bounds.top}px)`
          + ` scale(${previous[0].width / Math.max(1, bounds.width)}, ${previous[0].height / Math.max(1, bounds.height)})` },
        { transform: 'none' },
      ], { duration, easing: style.getPropertyValue('--copylc-choice-easing').trim(), fill: 'both' });
      layout.classList.add('copylc-mode-changing');
      if (!active) {
        for (const [key, value] of Object.entries({ left: previous[1].left, top: previous[1].top,
          width: previous[1].width, height: previous[1].height })) {
          code.style.setProperty(`--copylc-code-${key}`, `${value}px`);
        }
        code.classList.add('copylc-code-leaving');
        code.inert = true;
      }
      const codeAnimation = code.animate(active
        ? [{ transform: 'scale(0)', opacity: 0 }, { transform: 'none', opacity: 1 }]
        : [{ transform: 'none', opacity }, { transform: 'scale(0)', opacity: 0 }],
      { duration, easing: style.getPropertyValue('--copylc-choice-easing').trim(), fill: 'both' });
      problem.style.transformOrigin = 'top left';
      code.style.transformOrigin = origin;
      motions.set(problem, problemAnimation);
      motions.set(code, codeAnimation);
      void Promise.all([problemAnimation.finished, codeAnimation.finished]).then(() => {
        if (sequence !== modeSequence) return;
        stopMotion();
        schedule();
      }).catch(() => {});
    }
    schedule();
  });
  mode.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  const resize = new ResizeObserver(schedule);
  [layout, document.body].forEach((element) => resize.observe(element));
  const resized = () => {
    cancel();
    stopMotion();
    schedule();
  };
  window.addEventListener('resize', resized);
  portrait.addEventListener('change', cancel);
  document.addEventListener('keydown', escape);
  schedule();
  window.addEventListener('pagehide', () => {
    fullscreen.dispose();
    finish(false);
    stopMotion();
    cancelAnimationFrame(frame);
    resize.disconnect();
    mode.disconnect();
    window.removeEventListener('resize', resized);
    portrait.removeEventListener('change', cancel);
    document.removeEventListener('keydown', escape);
  }, { once: true });
}
