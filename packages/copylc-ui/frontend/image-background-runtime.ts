import {
  backgroundChangeEvent, backgroundImageRevisionKey, backgroundImageStore, backgroundModeKey,
  StoredBackgroundImage, storedImageBackgroundEnabled,
} from './image-background-state';

interface ImageBackgroundRuntime {
  enabled: boolean;
  name: string;
  saved: boolean;
  unavailable: boolean;
  inspect: () => Promise<void>;
  select: (file: File) => Promise<void>;
  enable: () => Promise<void>;
  disable: () => void;
  remove: () => Promise<void>;
}

declare global {
  interface Window { copylcImageBackground?: ImageBackgroundRuntime }
}

export function initializeImageBackgroundRuntime(): ImageBackgroundRuntime {
  if (window.copylcImageBackground) return window.copylcImageBackground;
  const controller = new AbortController();
  const { signal } = controller;
  const layer = document.createElement('div');
  layer.className = 'copylc-image-background';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  let record: StoredBackgroundImage | null = null;
  let persisted = true;
  let serial = 0;
  let disposed = false;
  const urls = new Set<string>();
  let displayedURL = '';
  let imageController: AbortController | undefined;
  let sizeObserver: ResizeObserver | undefined;
  let pending = 0;
  const nextRevision = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const notify = () => window.dispatchEvent(new Event(backgroundChangeEvent));
  function clear() {
    imageController?.abort();
    sizeObserver?.disconnect();
    cancelAnimationFrame(pending);
    pending = 0;
    layer.replaceChildren();
    layer.remove();
    if (displayedURL) URL.revokeObjectURL(displayedURL);
    urls.delete(displayedURL);
    displayedURL = '';
  }
  async function decode(file: Blob) {
    const url = URL.createObjectURL(file);
    urls.add(url);
    const image = new Image();
    image.alt = '';
    image.decoding = 'async';
    image.src = url;
    try {
      await image.decode();
      if (!image.naturalWidth || !image.naturalHeight || disposed) throw new Error('Background image unavailable');
      return { image, url };
    } catch (error) {
      URL.revokeObjectURL(url);
      urls.delete(url);
      throw error;
    }
  }
  function release(url: string) {
    URL.revokeObjectURL(url);
    urls.delete(url);
  }
  function show(image: HTMLImageElement, url: string) {
    clear();
    displayedURL = url;
    layer.append(image);
    document.body.prepend(layer);
    imageController = new AbortController();
    const imageSignal = imageController.signal;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let overflow = 0;
    let scrollRange = 0;
    let measure = true;
    function schedule(resize = false) {
      measure ||= resize;
      pending ||= requestAnimationFrame(() => {
        pending = 0;
        if (measure) {
          measure = false;
          const width = document.documentElement.clientWidth;
          const height = innerHeight;
          const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
          const renderedHeight = image.naturalHeight * scale;
          overflow = Math.max(0, renderedHeight - height);
          scrollRange = Math.max(0, document.documentElement.scrollHeight - height);
          image.style.height = overflow > 0 ? `${renderedHeight}px` : '';
        }
        const distance = reducedMotion.matches || scrollRange === 0 ? 0
          : Math.min(overflow, scrollRange) * Math.max(0, Math.min(1, scrollY / scrollRange));
        image.style.transform = overflow > 0 ? `translateY(${-distance}px)` : '';
      });
    }
    window.addEventListener('scroll', () => schedule(), { passive: true, signal: imageSignal });
    window.addEventListener('resize', () => schedule(true), { signal: imageSignal });
    reducedMotion.addEventListener('change', () => schedule(), { signal: imageSignal });
    sizeObserver = new ResizeObserver(() => schedule(true));
    sizeObserver.observe(document.documentElement);
    sizeObserver.observe(document.body);
    schedule(true);
  }
  function saveMode(enabled: boolean) {
    try {
      localStorage.setItem(backgroundModeKey, enabled ? 'image' : 'bubbles');
      return true;
    } catch { return false; }
  }
  const runtime: ImageBackgroundRuntime = {
    enabled: storedImageBackgroundEnabled(), name: '', saved: true, unavailable: false,
    async inspect() {
      const current = ++serial;
      try {
        const stored = await backgroundImageStore('read');
        if (disposed || current !== serial) return;
        record = stored;
        persisted = true;
        runtime.name = record?.name || '';
        runtime.unavailable = runtime.enabled && !record;
        if (runtime.enabled && record) {
          const decoded = await decode(record.file);
          if (disposed || current !== serial || !runtime.enabled) release(decoded.url);
          else show(decoded.image, decoded.url);
        }
      } catch {
        if (disposed || current !== serial) return;
        runtime.unavailable = runtime.enabled;
        runtime.saved = false;
      }
      if (!disposed && current === serial) notify();
    },
    async select(file) {
      const current = ++serial;
      const decoded = await decode(file);
      if (disposed || current !== serial) {
        release(decoded.url);
        return;
      }
      const next = { file, name: file.name, revision: nextRevision() };
      persisted = true;
      try { await backgroundImageStore('write', next); } catch {
        persisted = false;
      }
      if (disposed || current !== serial) {
        release(decoded.url);
        return;
      }
      record = next;
      runtime.name = next.name;
      runtime.enabled = true;
      runtime.unavailable = false;
      runtime.saved = persisted && saveMode(true);
      if (persisted) {
        try { localStorage.setItem(backgroundImageRevisionKey, next.revision); } catch {
          runtime.saved = false;
        }
      }
      show(decoded.image, decoded.url);
      notify();
    },
    async enable() {
      if (!record) await runtime.inspect();
      if (!record || disposed) throw new Error('Background image unavailable');
      const current = ++serial;
      const decoded = await decode(record.file);
      if (disposed || current !== serial) {
        release(decoded.url);
        return;
      }
      runtime.enabled = true;
      runtime.unavailable = false;
      runtime.saved = persisted && saveMode(true);
      show(decoded.image, decoded.url);
      notify();
    },
    disable() {
      serial++;
      runtime.enabled = false;
      runtime.unavailable = false;
      runtime.saved = saveMode(false);
      clear();
      notify();
    },
    async remove() {
      runtime.disable();
      const current = ++serial;
      let removed = true;
      try { await backgroundImageStore('remove'); } catch {
        removed = false;
      }
      if (disposed || current !== serial) return;
      record = null;
      runtime.name = '';
      runtime.saved &&= removed;
      try { localStorage.setItem(backgroundImageRevisionKey, nextRevision()); } catch {
        runtime.saved = false;
      }
      notify();
    },
  };
  window.copylcImageBackground = runtime;
  window.addEventListener('storage', (event) => {
    if (event.key !== backgroundModeKey && event.key !== backgroundImageRevisionKey && event.key !== null) return;
    serial++;
    runtime.enabled = storedImageBackgroundEnabled();
    runtime.saved = true;
    if (!runtime.enabled) clear();
    notify();
    void runtime.inspect();
  }, { signal });
  window.addEventListener('pagehide', () => {
    disposed = true;
    serial++;
    controller.abort();
    clear();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    delete window.copylcImageBackground;
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) initializeImageBackgroundRuntime();
    }, { once: true });
  }, { once: true });
  if (runtime.enabled) void runtime.inspect();
  return runtime;
}
