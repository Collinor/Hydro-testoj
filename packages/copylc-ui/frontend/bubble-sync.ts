import configuration from './bubble-background.json';
import { BubbleSnapshot, readBubblePreferences, validateBubbleSnapshot } from './bubble-state';
import { advanceWaveState } from './wave-state';

const syncKey = 'copylc-ui/bubble-sync';
interface SharedBackground { snapshot: BubbleSnapshot, capturedAt: number, running: boolean }

export function synchronizeBubbleBackground(options: {
  capture: () => BubbleSnapshot;
  restore: (snapshot: BubbleSnapshot) => void;
  eligible: () => boolean;
  changed: () => void;
}) {
  let channel: BroadcastChannel;
  try {
    if (navigator.locks && typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(syncKey);
  } catch {}
  let leader = !channel;
  let latest: SharedBackground | null = null;
  let deferred: unknown;
  let request: AbortController;
  let release: (() => void) | undefined;
  let closed = false;
  let publishTimer = 0;
  function accept(value: unknown) {
    if (!value || typeof value !== 'object') return null;
    const shared = value as SharedBackground;
    const snapshot = validateBubbleSnapshot(shared.snapshot, readBubblePreferences());
    if (!snapshot || !Number.isFinite(shared.capturedAt) || shared.capturedAt < 0
      || shared.capturedAt > Date.now() || typeof shared.running !== 'boolean') return null;
    return { ...shared, snapshot };
  }
  function stored() {
    try {
      return accept(JSON.parse(localStorage.getItem(syncKey) || 'null'));
    } catch { return null; }
  }
  function restoreLatest() {
    if (!latest || !validateBubbleSnapshot(latest.snapshot, readBubblePreferences())) return;
    const elapsed = latest.running ? Math.max(0, Date.now() - latest.capturedAt) : 0;
    options.restore({ ...latest.snapshot,
      ...(latest.snapshot.wave ? { wave: advanceWaveState(latest.snapshot.wave,
        elapsed, latest.snapshot.preferences.density,
        latest.snapshot.preferences.colors.length, latest.snapshot.preferences.speed) } : {}),
      circles: latest.snapshot.circles
        .map((circle) => ({ ...circle, time: circle.time + elapsed }))
        .filter((circle) => circle.time < circle.delay + circle.duration) });
  }
  function publish(paused = false, persist = false) {
    clearTimeout(publishTimer);
    publishTimer = 0;
    if (!channel || !leader || closed) return;
    const snapshot = options.capture();
    latest = { snapshot, capturedAt: Date.now(), running: !paused && !snapshot.reduced && options.eligible() };
    if (persist) {
      try { localStorage.setItem(syncKey, JSON.stringify(latest)); } catch {}
    }
    channel.postMessage(latest);
  }
  function refresh() {
    if (!channel || closed) return;
    if (!options.eligible()) {
      if (leader) publish(true, true);
      leader = false;
      release?.();
      release = undefined;
      request?.abort();
      request = undefined;
      options.changed();
      return;
    }
    const received = accept(deferred);
    deferred = undefined;
    if (received && (!latest || received.capturedAt >= latest.capturedAt)) latest = received;
    const saved = stored();
    if (saved && (!latest || saved.capturedAt >= latest.capturedAt)) latest = saved;
    if (!leader) restoreLatest();
    channel.postMessage('request');
    options.changed();
    if (request) return;
    request = new AbortController();
    navigator.locks.request(syncKey, { signal: request.signal }, async () => {
      if (closed || !options.eligible()) return;
      const shared = stored();
      if (shared && (!latest || shared.capturedAt >= latest.capturedAt)) latest = shared;
      restoreLatest();
      leader = true;
      publish(false, true);
      options.changed();
      await new Promise<void>((resolve) => { release = resolve; });
    }).catch(() => {});
  }
  if (channel) {
    latest = stored();
    channel.onmessage = (event) => {
      if (event.data === 'request') {
        publish();
        return;
      }
      if (leader || closed) return;
      if (!options.eligible()) {
        deferred = event.data;
        return;
      }
      const shared = accept(event.data);
      if (!shared || (latest && shared.capturedAt < latest.capturedAt)) return;
      latest = shared;
      if (options.eligible()) restoreLatest();
    };
  }
  return {
    isLeader: () => leader,
    publish,
    queuePublish() {
      if (!channel || !leader || closed || publishTimer) return;
      publishTimer = window.setTimeout(() => publish(), configuration.syncIntervalMs);
    },
    refresh,
    close: () => {
      if (leader) publish(true, true);
      closed = true;
      clearTimeout(publishTimer);
      leader = false;
      release?.();
      request?.abort();
      channel?.close();
    },
  };
}
