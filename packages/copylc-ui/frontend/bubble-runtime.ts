import configuration from './bubble-background.json';
import { bubblePosition, bubbleRiseSpeed } from './bubble-motion';
import { createBubblePlacement } from './bubble-placement';
import { createBubbleRenderer } from './bubble-renderer';
import {
  backgroundDiameterRange, BubbleCircle, BubblePoint, BubblePreferences, bubbleSessionKey, BubbleSnapshot,
  bubbleStorageKey, normalizeBubblePreferences, readBubblePreferences, readBubbleSnapshot,
} from './bubble-state';
import { synchronizeBubbleBackground } from './bubble-sync';
import { backgroundChangeEvent, imageBackgroundEnabled } from './image-background-state';
import { advanceWaveState, createWaveState, WaveState } from './wave-state';

interface BubbleRuntime {
  preferences: BubblePreferences;
  update: (preferences: BubblePreferences) => void;
  snapshot: () => BubbleSnapshot;
}
declare global {
  interface Window { copylcBubbleRuntime?: BubbleRuntime }
}
const random = (min: number, max: number) => min + Math.random() * (max - min);
function trajectory(width: number, height: number, radius: number, requestedDistance: number,
  placement: ReturnType<typeof createBubblePlacement>) {
  const inset = radius * configuration.radiusInset;
  const rule = configuration.bubbleMotion;
  const amplitude = radius * 2 * random(rule.amplitudeRatio.min, rule.amplitudeRatio.max);
  const distance = Math.min(requestedDistance, height * (1 - configuration.spawnMinYRatio) - inset * 2);
  const point = placement.choose({ x: inset + amplitude, y: Math.max(height * configuration.spawnMinYRatio, inset + distance) },
    { x: width - inset - amplitude, y: height - inset }, radius, true);
  const path: BubblePoint[] = [{ ...point, offset: 0 }, { x: point.x, y: point.y - distance, offset: 1 }];
  return { path, distance, sway: { amplitude, phase: random(0, Math.PI),
    cycles: distance / (radius * 2 * random(rule.diametersPerCycle.min, rule.diametersPerCycle.max)) } };
}

export function initializeBubbleRuntime(): BubbleRuntime {
  if (window.copylcBubbleRuntime) return window.copylcBubbleRuntime;
  const controller = new AbortController();
  const { signal } = controller;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const layer = document.createElement('div');
  layer.className = 'copylc-bubble-background';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  let runtime: BubbleRuntime;
  const active = new Map<string, {
    state: BubbleCircle;
    element: HTMLElement;
    movement?: Animation;
    fading?: Animation;
  }>();
  let width = document.documentElement.clientWidth;
  let height = innerHeight;
  let pending = 0;
  let spawnTimer = 0;
  let disposed = false;
  let imageEnabled = imageBackgroundEnabled();
  let revision = 0;
  let serial = 0;
  const prefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let synchronization: ReturnType<typeof synchronizeBubbleBackground>;
  let wave: WaveState;
  let waveCapturedAt = performance.now();
  let waveRunning = false;
  function state(at = performance.now()): BubbleSnapshot {
    if (reducedMotion.matches) {
      clearTimeout(spawnTimer);
      spawnTimer = 0;
      for (const circle of active.values()) {
        if (circle.movement?.playState === 'running') {
          const time = circle.movement.currentTime;
          circle.movement.pause();
          circle.movement.currentTime = time;
        }
        if (circle.fading?.playState === 'running') {
          const time = circle.fading.currentTime;
          circle.fading.pause();
          circle.fading.currentTime = time;
        }
      }
    }
    if (wave) {
      const running = !disposed && !document.hidden && !reducedMotion.matches
        && runtime.preferences.enabled && !imageEnabled && layer.isConnected;
      const elapsed = waveRunning && running ? Math.max(0, at - waveCapturedAt) : 0;
      wave = advanceWaveState(wave, elapsed,
        runtime.preferences.density, runtime.preferences.colors.length, runtime.preferences.speed);
      waveRunning = running;
      waveCapturedAt = at;
    }
    return {
      version: configuration.sessionVersion, width, height, preferences: runtime.preferences, reduced: reducedMotion.matches,
      ...(runtime.preferences.theme === 'waves' ? { wave } : {}),
      circles: [...active.values()].map((circle) => ({
        ...circle.state, time: Math.max(0, Math.min(circle.state.duration + circle.state.delay,
          circle.movement?.playState === 'running' && circle.movement.startTime !== null
            ? at - Number(circle.movement.startTime) : Number(circle.movement?.currentTime ?? circle.state.time))),
      })),
    };
  }
  const renderer = createBubbleRenderer(layer, state);
  function save(force = false) {
    if (!force && imageEnabled) return;
    try {
      if (runtime.preferences.enabled) sessionStorage.setItem(bubbleSessionKey, JSON.stringify(state()));
      else sessionStorage.removeItem(bubbleSessionKey);
    } catch {}
  }
  function clear() {
    waveRunning = false;
    renderer.stop();
    revision++;
    clearTimeout(spawnTimer);
    spawnTimer = 0;
    for (const circle of active.values()) {
      if (circle.movement) circle.movement.onfinish = null;
      circle.movement?.cancel();
      circle.fading?.cancel();
      circle.element.remove();
    }
    active.clear();
    layer.remove();
  }
  function createCircle(minimum: number, maximum: number, initial: boolean): { circle: BubbleCircle, capturedAt: number } {
    const { preferences } = runtime;
    const ripple = preferences.theme === 'ripples';
    const capturedAt = performance.now();
    const placement = createBubblePlacement(state(capturedAt).circles, width, height, reducedMotion.matches);
    const diameter = minimum + Math.random() ** 2 * (maximum - minimum);
    const expansion = ripple ? random(configuration.ripple.expansion.min, configuration.ripple.expansion.max) : 1;
    const duration = random(configuration.lifetimeSeconds.min, configuration.lifetimeSeconds.max) * 1000 / (ripple ? preferences.speed : 1);
    const distance = bubbleRiseSpeed(diameter, minimum, maximum) * preferences.speed * duration / 1000;
    const movement = ripple ? null : trajectory(width, height, diameter / 2, distance, placement);
    const circle: BubbleCircle = {
      id: `${prefix}-${serial++}`, diameter, expansion,
      color: preferences.colors.length ? preferences.colors[Math.floor(Math.random() * preferences.colors.length)] : null,
      opacity: 1 - random(configuration.transparency.min, configuration.transparency.max),
      duration: movement ? duration * movement.distance / distance : duration,
      delay: initial ? random(0, configuration.initialDelaySeconds) * 1000 : 0,
      fade: random(configuration.fadeSeconds.min, configuration.fadeSeconds.max) * 1000 / duration / (ripple ? preferences.speed : 1),
      path: movement ? movement.path : (() => {
        const center = placement.choose({ x: 0, y: 0 }, { x: width, y: height }, diameter / 2);
        return [{ ...center, offset: 0 }, { ...center, offset: 1 }];
      })(), time: 0,
      ...(movement ? { sway: movement.sway } : {}),
    };
    return { circle, capturedAt };
  }
  function diameterLimits() {
    return backgroundDiameterRange(runtime.preferences);
  }
  function attach(circle: BubbleCircle, capturedAt = performance.now()) {
    const element = document.createElement('span');
    element.className = 'copylc-bubble';
    element.dataset.copylcBackgroundTheme = runtime.preferences.theme;
    element.dataset.copylcBubbleId = circle.id;
    element.style.width = `${circle.diameter}px`;
    element.style.height = `${circle.diameter}px`;
    if (circle.color) element.style.setProperty('--copylc-bubble-color', circle.color);
    const frames = circle.path.map((point) => {
      const scale = circle.expansion === 1 ? '' : ` scale(${1 + (circle.expansion - 1) * point.offset})`;
      return { transform: `translate(${point.x - circle.diameter / 2}px, ${point.y - circle.diameter / 2}px)${scale}`, offset: point.offset };
    });
    element.style.transform = frames[0].transform;
    layer.appendChild(element);
    if (reducedMotion.matches) {
      const phase = Math.max(0, Math.min(1, (circle.time - circle.delay) / circle.duration));
      const position = bubblePosition(circle);
      const left = position.x - circle.diameter / 2;
      const top = position.y - circle.diameter / 2;
      element.style.transform = `translate(${left}px, ${top}px) scale(${1 + (circle.expansion - 1) * phase})`;
      element.style.opacity = String(circle.opacity);
      active.set(circle.id, { state: circle, element });
      return;
    }
    const options = { duration: circle.duration, delay: circle.delay, fill: 'both' as const };
    const movement = element.animate(frames, options);
    const fading = element.animate([
      { opacity: 0, offset: 0 }, { opacity: circle.opacity, offset: circle.fade },
      { opacity: circle.opacity, offset: 1 - circle.fade }, { opacity: 0, offset: 1 },
    ], options);
    movement.currentTime = circle.time;
    fading.currentTime = circle.time;
    if (!document.hidden) movement.startTime = capturedAt - circle.time;
    if (movement.startTime !== null) fading.startTime = movement.startTime;
    active.set(circle.id, { state: circle, element, movement, fading });
    if (document.hidden) {
      movement.pause();
      fading.pause();
    }
    const generation = revision;
    movement.onfinish = () => {
      if (disposed || generation !== revision) return;
      movement.cancel();
      fading.cancel();
      element.remove();
      active.delete(circle.id);
    };
  }
  function scheduleSpawn() {
    clearTimeout(spawnTimer);
    spawnTimer = 0;
    if (disposed || Math.min(width, height) <= 0 || document.hidden || reducedMotion.matches || !runtime.preferences.enabled || imageEnabled
      || (synchronization && !synchronization.isLeader())) return;
    if (runtime.preferences.theme === 'waves') {
      const captured = state();
      const nextDirection = (Math.floor(captured.wave.time / (configuration.wave.directionSeconds * 1000)) + 1)
        * configuration.wave.directionSeconds * 1000;
      const emissionDelay = (captured.wave.nextWave - captured.wave.emissionTime) / runtime.preferences.speed;
      const motionDelay = nextDirection - captured.wave.time;
      const rotationDelay = captured.wave.rotation.nextAt - captured.wave.rotationTime;
      spawnTimer = window.setTimeout(() => {
        state();
        synchronization?.queuePublish();
        scheduleSpawn();
      }, Math.max(1, Math.ceil(Math.min(emissionDelay, motionDelay, rotationDelay))));
      return;
    }
    const shortest = Math.min(width, height);
    const baseline = Math.ceil(width * height / shortest ** 2 * configuration.circlesPerSquare);
    const duration = (configuration.lifetimeSeconds.min + configuration.lifetimeSeconds.max) * 500;
    const speed = runtime.preferences.theme === 'ripples' ? runtime.preferences.speed : 1;
    spawnTimer = window.setTimeout(() => {
      const limits = diameterLimits();
      const minimum = shortest * limits.min;
      const maximum = shortest * limits.max;
      if (maximum >= minimum) {
        const next = createCircle(minimum, maximum, false);
        attach(next.circle, next.capturedAt);
        synchronization?.queuePublish();
      }
      scheduleSpawn();
    }, duration / (baseline * runtime.preferences.density * speed));
  }
  function removeCircle(id: string) {
    const circle = active.get(id);
    if (!circle) return;
    if (circle.movement) circle.movement.onfinish = null;
    circle.movement?.cancel();
    circle.fading?.cancel();
    circle.element.remove();
    active.delete(id);
  }
  function rebuild(snapshot?: BubbleSnapshot | null, incremental = false) {
    const capturedAt = performance.now();
    if (!incremental) clear();
    width = document.documentElement.clientWidth;
    height = innerHeight;
    if (disposed || !runtime.preferences.enabled || imageBackgroundEnabled() || Math.min(width, height) <= 0) return;
    document.body.prepend(layer);
    if (runtime.preferences.theme === 'waves') {
      const frozen = incremental && reducedMotion.matches && wave && wave.seed === snapshot?.wave?.seed;
      if (!frozen) {
        wave = snapshot?.wave
          ? advanceWaveState(snapshot.wave, 0, runtime.preferences.density, runtime.preferences.colors.length) : createWaveState();
      }
      waveCapturedAt = capturedAt;
      waveRunning = !document.hidden && !reducedMotion.matches;
      scheduleSpawn();
      renderer.refresh();
      return;
    }
    wave = undefined;
    if (snapshot) {
      const viewportWidth = width;
      const viewportHeight = height;
      const ratio = Math.min(width, height) / Math.min(snapshot.width, snapshot.height);
      const retained = new Set<string>();
      for (const original of snapshot.circles) {
        if (original.time >= original.delay + original.duration) continue;
        const diameter = original.diameter * ratio;
        const inset = runtime.preferences.theme === 'ripples' ? 0 : diameter / 2 * configuration.radiusInset;
        const amplitude = original.sway ? original.sway.amplitude * ratio : 0;
        const origin = original.path[0];
        const spanX = Math.max(...original.path.map((point) => point.x)) - Math.min(...original.path.map((point) => point.x));
        const spanY = Math.max(...original.path.map((point) => point.y)) - Math.min(...original.path.map((point) => point.y));
        const pathRatio = Math.min(ratio, spanX ? width / spanX : ratio,
          spanY ? height * (1 - configuration.spawnMinYRatio) / spanY : ratio);
        const deltas = original.path.map((point) => ({ x: (point.x - origin.x) * pathRatio, y: (point.y - origin.y) * pathRatio }));
        const start = {
          x: Math.max(inset + amplitude - Math.min(...deltas.map((point) => point.x)),
            Math.min(viewportWidth - inset - amplitude - Math.max(...deltas.map((point) => point.x)), origin.x * viewportWidth / snapshot.width)),
          y: Math.max(inset - Math.min(...deltas.map((point) => point.y)),
            runtime.preferences.theme === 'ripples' ? 0 : height * configuration.spawnMinYRatio,
            Math.min(viewportHeight - inset - Math.max(...deltas.map((point) => point.y)), origin.y * viewportHeight / snapshot.height)),
        };
        const circle = width === snapshot.width && height === snapshot.height ? original : {
          ...original, diameter, ...(original.sway ? { sway: { ...original.sway, amplitude,
            cycles: original.sway.cycles * pathRatio / ratio } } : {}),
          path: original.path.map((point, index) => ({
            ...point, x: start.x + deltas[index].x, y: start.y + deltas[index].y,
          })),
        };
        retained.add(circle.id);
        const current = active.get(circle.id);
        if (current && (!reducedMotion.matches || current.state.time === circle.time)
          && JSON.stringify({ ...current.state, time: 0 }) === JSON.stringify({ ...circle, time: 0 })) {
          if (current.movement && Math.abs(Number(current.movement.currentTime) - circle.time) > configuration.syncToleranceMs) {
            current.movement.startTime = capturedAt - circle.time;
            if (current.fading) current.fading.startTime = current.movement.startTime;
          }
          if (!document.hidden && current.movement?.playState === 'paused') current.movement.play();
        } else {
          if (current) removeCircle(circle.id);
          attach(circle, capturedAt);
        }
      }
      if (incremental) for (const id of active.keys()) if (!retained.has(id)) removeCircle(id);
      scheduleSpawn();
      renderer.refresh();
      return;
    }
    const shortest = Math.min(width, height);
    const limits = diameterLimits();
    const minimum = shortest * limits.min;
    const count = Math.ceil(width * height / shortest ** 2 * configuration.circlesPerSquare);
    for (let index = 0; index < count; index++) {
      const maximum = shortest * limits.max;
      const next = createCircle(minimum, Math.max(minimum, maximum), true);
      attach(next.circle, next.capturedAt);
    }
    scheduleSpawn();
    renderer.refresh();
  }
  function update(preferences: BubblePreferences) {
    const next = normalizeBubblePreferences(preferences);
    if (JSON.stringify(next) === JSON.stringify(runtime.preferences)) return;
    const speedOnly = runtime.preferences.theme === 'waves'
      && JSON.stringify({ ...runtime.preferences, speed: next.speed }) === JSON.stringify(next);
    const snapshot = speedOnly ? state() : undefined;
    runtime.preferences = next;
    rebuild(snapshot);
    save();
    synchronization?.publish(false, true);
    synchronization?.refresh();
  }
  runtime = { preferences: readBubblePreferences(), update, snapshot: state };
  window.copylcBubbleRuntime = runtime;
  window.addEventListener(backgroundChangeEvent, () => {
    const next = imageBackgroundEnabled();
    if (next === imageEnabled) return;
    imageEnabled = next;
    if (next) save(true);
    if (next) synchronization?.refresh();
    rebuild(next ? null : readBubbleSnapshot(runtime.preferences));
    synchronization?.refresh();
  }, { signal });
  window.addEventListener('storage', (event) => {
    if (event.key === bubbleStorageKey || event.key === null) update(readBubblePreferences());
  }, { signal });
  window.addEventListener('resize', () => {
    pending ||= requestAnimationFrame(() => {
      pending = 0;
      if (width !== document.documentElement.clientWidth || height !== innerHeight) {
        if (!synchronization || synchronization.isLeader()) {
          rebuild(runtime.preferences.theme === 'waves' ? state() : undefined);
          synchronization?.publish();
        }
        synchronization?.refresh();
      }
    });
  }, { signal });
  reducedMotion.addEventListener('change', () => {
    rebuild(state());
    synchronization?.publish();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (wave) state();
    waveRunning = !document.hidden && !reducedMotion.matches;
    for (const circle of active.values()) {
      if (document.hidden) {
        if (circle.movement) {
          const time = circle.movement.currentTime;
          circle.movement.pause();
          circle.movement.currentTime = time;
        }
        if (circle.fading?.playState !== 'idle') circle.fading?.pause();
      } else {
        circle.movement?.play();
        circle.fading?.play();
      }
    }
    if (document.hidden) {
      clearTimeout(spawnTimer);
      spawnTimer = 0;
      save();
    } else scheduleSpawn();
    synchronization?.refresh();
    renderer.refresh();
  }, { signal });
  window.addEventListener('pagehide', () => {
    save();
    synchronization?.close();
    disposed = true;
    cancelAnimationFrame(pending);
    controller.abort();
    clear();
    renderer.close();
    delete window.copylcBubbleRuntime;
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) initializeBubbleRuntime();
    }, { once: true });
  }, { once: true });
  rebuild(readBubbleSnapshot(runtime.preferences));
  synchronization = synchronizeBubbleBackground({
    capture: state,
    restore: (snapshot) => rebuild(snapshot, true),
    eligible: () => !disposed && !document.hidden && runtime.preferences.enabled && !imageEnabled,
    changed: scheduleSpawn,
  });
  synchronization.refresh();
  return runtime;
}
