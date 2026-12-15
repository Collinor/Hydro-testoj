import { componentSurfaceCssValue, currentTheme } from './theme';

export const pageTransitionStorageKey = 'copylc-ui/page-transition';
const handoffKey = 'copylc-ui/page-transition-entry';
const curtainSelector = '[data-copylc-page-curtain]';
const circularTransitionSpeed = 0.6;
export const pageLayoutRecoveryDelay = 5000;
const maximumRevealFrameStep = 50;

export function readPageTransition() {
  try {
    return localStorage.getItem(pageTransitionStorageKey) === 'true';
  } catch { return false; }
}

interface Origin { x: number, y: number }
type Handoff = Origin & { url: string };

function takeHandoff(): Handoff | null {
  try {
    const saved = sessionStorage.getItem(handoffKey);
    sessionStorage.removeItem(handoffKey);
    if (saved) {
      const entry = JSON.parse(saved) as Handoff;
      if (entry.url === location.href && [entry.x, entry.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return entry;
    }
  } catch {}
  return null;
}

function linkDestination(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.composedPath().find((element): element is HTMLAnchorElement => element instanceof HTMLAnchorElement);
  if (!link?.hasAttribute('href') || link.hasAttribute('download') || link.hasAttribute('ping')
    || link.hasAttribute('attributionsrc') || link.hasAttribute('referrerpolicy') || link.relList.contains('noreferrer')) return null;
  const target = link.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target');
  if (target && target.toLowerCase() !== '_self') return null;
  const url = new URL(link.href);
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== location.origin) return null;
  if (url.pathname === location.pathname && url.search === location.search && (url.hash || location.hash || url.href === location.href)) return null;
  return { link, url };
}

export function prepareCircularPageTransition(reduced: MediaQueryList, finishComponents: () => void) {
  const root = document.documentElement;
  const entry = takeHandoff();
  let animation: Animation;
  let outgoing: Origin;
  let committing = false;
  let swapped = false;
  let frame = 0;
  let layoutObserver: MutationObserver;
  let layoutTimeout = 0;
  const active = () => root.hasAttribute('data-copylc-page-circle');
  const stopWaitingForLayout = () => {
    layoutObserver?.disconnect();
    clearTimeout(layoutTimeout);
  };
  const clear = () => {
    cancelAnimationFrame(frame);
    stopWaitingForLayout();
    animation?.cancel();
    animation = undefined;
    outgoing = undefined;
    committing = false;
    swapped = false;
    delete root.dataset.copylcPageCircle;
    document.querySelector<HTMLElement>(`${curtainSelector}:popover-open`)?.hidePopover();
  };
  const setMode = (mode: 'cover' | 'covered' | 'reveal') => {
    root.style.setProperty('--copylc-page-curtain-color', componentSurfaceCssValue(currentTheme(), 1));
    root.dataset.copylcPageCircle = mode;
    finishComponents();
  };
  const expand = (point: Origin) => {
    const curtain = document.querySelector<HTMLElement>(curtainSelector);
    if (!curtain) return null;
    const style = getComputedStyle(root);
    const time = style.getPropertyValue('--copylc-choice-duration').trim();
    const duration = Number.parseFloat(time) * (time.endsWith('ms') ? 1 : 1000) / circularTransitionSpeed;
    if (!duration) return null;
    if (curtain.hasAttribute('popover')) curtain.showPopover?.();
    const x = point.x * innerWidth;
    const y = point.y * innerHeight;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    curtain.style.setProperty('--copylc-page-circle-center', `${x}px ${y}px`);
    return curtain.animate([
      { '--copylc-page-circle-radius': '0px' },
      { '--copylc-page-circle-radius': `calc(${Math.ceil(radius)}px + var(--copylc-page-circle-band) + 1px)` },
    ], { duration, easing: style.getPropertyValue('--copylc-choice-easing').trim(), fill: 'both' });
  };

  if (entry && !reduced.matches && readPageTransition()) {
    setMode('covered');
    const reveal = async () => {
      await document.fonts.ready;
      if (root.dataset.copylcPageCircle !== 'covered' || outgoing) return;
      const start = () => {
        stopWaitingForLayout();
        setMode('reveal');
        const revealing = expand(entry);
        if (!revealing) {
          clear();
          return;
        }
        animation = revealing;
        revealing.pause();
        revealing.currentTime = 0;
        const duration = Number(revealing.effect.getComputedTiming().endTime);
        let previous: number;
        const advance = (now: number) => {
          if (animation !== revealing) return;
          const elapsed = Math.min(Math.max(0, now - (previous ?? now)), maximumRevealFrameStep);
          previous = now;
          const time = Number(revealing.currentTime) + elapsed;
          if (time >= duration) revealing.finish();
          else {
            revealing.currentTime = time;
            frame = requestAnimationFrame(advance);
          }
        };
        revealing.finished.then(() => { if (animation === revealing) clear(); }, () => {});
        frame = requestAnimationFrame(advance);
      };
      const checkLayout = (force = false) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (root.dataset.copylcPageCircle !== 'covered' || outgoing) return;
          const pending = root.querySelectorAll<HTMLElement>('[data-copylc-motion-layout="pending"]');
          if (force || ![...pending].some((element) => element.getClientRects().length)) start();
        });
      };
      layoutObserver = new MutationObserver(() => checkLayout());
      layoutObserver.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-copylc-motion-layout'] });
      layoutTimeout = window.setTimeout(() => {
        stopWaitingForLayout();
        checkLayout(true);
      }, pageLayoutRecoveryDelay);
      checkLayout();
    };
    if (document.readyState === 'complete') void reveal();
    else window.addEventListener('load', reveal, { once: true });
  }

  if (!('onpageswap' in window) || !window.navigation) return active;
  window.addEventListener('click', (event) => {
    if (reduced.matches || !readPageTransition() || committing) return;
    const destination = linkDestination(event);
    if (!destination || !document.querySelector(curtainSelector)) return;
    const bounds = destination.link.getBoundingClientRect();
    const clamp = (coordinate: number) => Math.max(0, Math.min(1, coordinate));
    const point = {
      x: clamp((event.detail ? event.clientX : bounds.left + bounds.width / 2) / innerWidth),
      y: clamp((event.detail ? event.clientY : bounds.top + bounds.height / 2) / innerHeight),
    };
    clear();
    setMode('cover');
    animation = expand(point);
    if (!animation) {
      clear();
      return;
    }
    event.preventDefault();
    outgoing = point;
    const covering = animation;
    covering.finished.then(() => {
      const release = () => { if (!swapped && animation === covering) clear(); };
      const navigate = () => {
        if (animation !== covering) return;
        committing = true;
        try {
          const result = window.navigation.navigate(destination.url.href);
          result.committed.catch(release);
          result.finished.catch(release);
        } catch { release(); }
      };
      root.dataset.copylcPageCircle = 'covered';
      if (document.hidden || reduced.matches) navigate();
      else {
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(navigate);
        });
      }
    }, () => {});
  });
  window.navigation.addEventListener('navigate', (event) => {
    if (committing) {
      const covering = animation;
      event.signal.addEventListener('abort', () => { if (!swapped && animation === covering) clear(); }, { once: true });
    } else if (outgoing) clear();
  });
  window.addEventListener('pageswap', (event) => {
    if (!active()) return;
    event.viewTransition?.skipTransition();
    const url = event.activation?.entry?.url;
    if (!outgoing || !committing) return;
    swapped = true;
    if (url && new URL(url).origin === location.origin) {
      try { sessionStorage.setItem(handoffKey, JSON.stringify({ ...outgoing, url })); } catch {}
    }
  });
  window.addEventListener('pagehide', () => {
    if (!committing) clear();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) clear();
  });
  window.addEventListener('pagereveal', (event) => {
    if (active()) event.viewTransition?.skipTransition();
  });
  reduced.addEventListener('change', () => {
    if (!reduced.matches) return;
    if (outgoing) {
      if (!committing) animation?.finish();
    } else clear();
  });
  return active;
}
