import config from './library-cover.json';

type Shape = 'detailed' | 'card' | 'preview';
interface CoverPreset {
  tag: string;
  image?: string;
  color?: string;
}
const presets: CoverPreset[] = config.presets;
const svgNamespace = 'http://www.w3.org/2000/svg';

function metadata(source: HTMLElement) {
  const tags: string[] = JSON.parse(source.dataset.copylcCoverTags || '[]');
  const preset = presets.find(({ tag }) => tags.includes(tag));
  return { image: source.dataset.copylcCoverUrl || preset?.image, color: preset?.color };
}

export function mountLibraryCover(target: HTMLElement, shape: Shape, source: HTMLElement, signal: AbortSignal) {
  const { image, color } = metadata(source);
  const layer = document.createElement('span');
  layer.className = 'copylc-library-cover';
  layer.dataset.copylcCoverShape = shape;
  layer.setAttribute('aria-hidden', 'true');
  layer.style.setProperty('--copylc-cover-pattern-opacity', String(config.patternOpacity));
  if (color) layer.style.color = color;
  const drawing = document.createElementNS(svgNamespace, 'svg');
  layer.append(drawing);
  target.prepend(layer);

  const anchor = target.querySelector<HTMLElement>(shape === 'preview' ? '.copylc-preview-heading' : '.copylc-card-statistics');
  let lastGeometry = '';
  const paint = () => {
    const width = layer.clientWidth;
    const height = layer.clientHeight;
    if (!width || !height) return;
    const scoreBoundary = anchor ? anchor.offsetTop + anchor.offsetHeight / 2 : height;
    const end = shape === 'preview' ? (anchor?.offsetTop || 0) + (anchor?.offsetHeight || height)
      : Math.min(height, scoreBoundary);
    const id = shape === 'detailed' && target.querySelector('.copylc-library-problem > b, [data-copylc-cover-id]');
    const clear = Math.min(width, id ? id.getBoundingClientRect().right - target.getBoundingClientRect().left : height * 2);
    const geometry = `${width}/${height}/${end}/${clear}`;
    if (geometry === lastGeometry) return;
    lastGeometry = geometry;
    layer.style.setProperty('--copylc-cover-end', `${end}px`);
    drawing.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const fragment = document.createDocumentFragment();
    const dot = (left: number, top: number, radius: number) => {
      const circle = document.createElementNS(svgNamespace, 'circle');
      circle.setAttribute('cx', left.toFixed(2));
      circle.setAttribute('cy', top.toFixed(2));
      circle.setAttribute('r', radius.toFixed(2));
      fragment.append(circle);
    };
    if (shape === 'detailed') {
      layer.style.setProperty('--copylc-cover-clear', `${clear}px`);
      const denseRadius = height * config.rowDenseRadius;
      const halfChord = Math.sqrt(denseRadius ** 2 - (height / 2) ** 2);
      const denseWidth = width * config.rowDenseFraction;
      const intervals = Math.max(1, Math.ceil(denseWidth / (2 * halfChord)));
      for (let index = 0; index <= intervals; index++) {
        dot(denseWidth * index / intervals, height / 2, denseRadius);
      }
      for (const [left, top, radius] of config.rowCircles) {
        dot(width * left, height * top, height * radius);
      }
    } else {
      const spacing = width / (shape === 'preview' ? 13 : 7);
      const radius = spacing * 0.36 * (shape === 'preview' ? config.previewDiameterScale : config.cardDiameterScale);
      const cosine = Math.cos(Math.PI / 12);
      const sine = Math.sin(Math.PI / 12);
      const startRow = -Math.ceil(width * sine / spacing) - 1;
      for (let row = startRow; row * spacing < end + spacing; row++) {
        for (let column = -1; column * spacing < width + end * sine + spacing; column++) {
          const across = (column + (row % 2 ? 0.5 : 0)) * spacing;
          const down = row * spacing * Math.sqrt(3) / 2;
          const left = across * cosine - down * sine;
          const top = across * sine + down * cosine;
          const strength = 1 - Math.max(0, top) / end;
          if (strength > 0) dot(left, top, radius * strength ** config.dotTaper);
        }
      }
    }
    drawing.replaceChildren(fragment);
  };
  const observer = new ResizeObserver(paint);
  observer.observe(layer);
  if (anchor) observer.observe(anchor);
  if (shape === 'card') {
    for (const child of target.children) {
      if (child !== layer && child !== anchor) observer.observe(child);
    }
  }
  let layoutFrame = 0;
  target.addEventListener('copylc:card-layout', () => {
    layoutFrame ||= requestAnimationFrame(() => {
      layoutFrame = 0;
      paint();
    });
  }, { signal });
  if (image) {
    const picture = document.createElement('img');
    picture.alt = '';
    picture.loading = 'lazy';
    picture.decoding = 'async';
    picture.addEventListener('load', () => {
      drawing.setAttribute('hidden', '');
      layer.dataset.copylcCoverImage = '';
    }, { once: true });
    picture.addEventListener('error', () => picture.remove(), { once: true });
    picture.src = image;
    layer.append(picture);
  }
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(layoutFrame);
    observer.disconnect();
    layer.remove();
  }, { once: true });
}

export function initializeLibraryCovers(library: HTMLElement) {
  const live = new Map<HTMLElement, AbortController>();
  const selector = '.copylc-library-item[data-copylc-cover-key]';
  const update = () => {
    for (const [article, controller] of live) {
      if (library.contains(article)) continue;
      controller.abort();
      live.delete(article);
    }
    for (const article of library.querySelectorAll<HTMLElement>(selector)) {
      if (live.has(article)) continue;
      const controller = new AbortController();
      live.set(article, controller);
      mountLibraryCover(article, 'detailed', article, controller.signal);
      mountLibraryCover(article.querySelector('.copylc-library-card'), 'card', article, controller.signal);
    }
  };
  const observer = new MutationObserver((records) => {
    if (records.some((record) => [...record.addedNodes, ...record.removedNodes]
      .some((node) => node instanceof Element && (node.matches(selector) || node.querySelector(selector))))) update();
  });
  observer.observe(library, { childList: true, subtree: true });
  update();
  window.addEventListener('pagehide', () => {
    observer.disconnect();
    for (const controller of live.values()) controller.abort();
  }, { once: true });
}

export function initializeCoverEditor() {
  const editor = document.querySelector<HTMLElement>('[data-copylc-cover-editor]');
  if (!editor) return;
  const form = editor.closest('form');
  const picker = editor.querySelector<HTMLInputElement>('input[type="file"]');
  const payload = editor.querySelector<HTMLInputElement>('[name="copylcCover"]');
  const error = editor.querySelector<HTMLElement>('[role="alert"]');
  const title = form.querySelector<HTMLInputElement>('[name="title"]');
  const pid = form.querySelector<HTMLInputElement>('[name="pid"]');
  const difficulty = form.querySelector<HTMLInputElement>('[name="difficulty"]');
  const tags = form.querySelector<HTMLInputElement>('[name="tag"]');
  let previews: AbortController;
  let selection = 0;
  const render = () => {
    previews?.abort();
    previews = new AbortController();
    editor.dataset.copylcCoverTags = JSON.stringify(tags.value.replaceAll('，', ',').split(',').map((value) => value.trim()));
    for (const sample of editor.querySelectorAll<HTMLElement>('[data-copylc-cover-sample]')) {
      sample.querySelector('[data-copylc-cover-title]').textContent = title.value || title.placeholder;
      sample.querySelector('[data-copylc-cover-id]').textContent = pid.value || pid.placeholder;
      sample.querySelector('[data-copylc-cover-level]').textContent = difficulty.value || '0';
      mountLibraryCover(sample, sample.dataset.copylcCoverSample === 'card' ? 'card' : 'detailed', editor, previews.signal);
    }
  };
  form.addEventListener('input', (event) => {
    if (event.target === title || event.target === pid || event.target === difficulty || event.target === tags) render();
  });
  tags.addEventListener('change', render);
  picker.addEventListener('change', async () => {
    const request = ++selection;
    const file = picker.files[0];
    picker.setCustomValidity('');
    error.textContent = '';
    if (!file) {
      payload.value = '';
      delete editor.dataset.copylcCoverUrl;
      render();
      return;
    }
    picker.setCustomValidity(editor.dataset.coverError);
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      const ratio = Math.min(1, config.maxSide / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const context = canvas.getContext('2d', { alpha: false });
      context.fillStyle = getComputedStyle(editor).getPropertyValue('--lc-surface').trim();
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      let encoded = '';
      for (const quality of [0.86, 0.68, 0.5, 0.32]) {
        encoded = canvas.toDataURL('image/jpeg', quality);
        if (encoded.length - 'data:image/jpeg;base64,'.length <= Math.floor(config.maxBytes / 3) * 4) break;
        encoded = '';
      }
      if (!encoded) throw new Error();
      if (request !== selection) return;
      payload.value = encoded.split(',')[1];
      editor.dataset.copylcCoverUrl = encoded;
      picker.setCustomValidity('');
      render();
    } catch {
      if (request === selection) error.textContent = editor.dataset.coverError;
    }
  });
  render();
  window.addEventListener('pagehide', () => previews.abort(), { once: true });
}
