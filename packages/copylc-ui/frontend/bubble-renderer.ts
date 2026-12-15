import configuration from './bubble-background.json';
import { bubblePosition } from './bubble-motion';
import type { BubbleSnapshot } from './bubble-state';
import { drawWaveBackground } from './wave-renderer';

export function createBubbleRenderer(layer: HTMLElement, capture: () => BubbleSnapshot) {
  const canvas = document.createElement('canvas');
  canvas.className = 'copylc-bubble-canvas';
  const context = canvas.getContext('2d');
  const rule = configuration.rendering;
  let frame = 0;
  let previous = -Infinity;
  let accent = '';
  let closed = false;
  function paint(snapshot = capture()) {
    if (!context || closed || !layer.isConnected) return;
    const ratio = Math.min(rule.maxPixelRatio, devicePixelRatio,
      Math.sqrt(rule.maxPixels / (snapshot.width * snapshot.height)));
    const width = Math.max(1, Math.floor(snapshot.width * ratio));
    const height = Math.max(1, Math.floor(snapshot.height * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.setTransform(width / snapshot.width, 0, 0, height / snapshot.height, 0, 0);
    context.clearRect(0, 0, snapshot.width, snapshot.height);
    if (snapshot.preferences.theme === 'waves') {
      drawWaveBackground(context, snapshot, accent);
      return;
    }
    for (const circle of snapshot.circles) {
      const phase = Math.max(0, Math.min(1, (circle.time - circle.delay) / circle.duration));
      const alpha = snapshot.reduced ? circle.opacity
        : circle.opacity * Math.min(1, phase / circle.fade, (1 - phase) / circle.fade);
      if (alpha <= 0) continue;
      const { x: centerX, y: centerY } = bubblePosition(circle);
      const radius = circle.diameter * (1 + (circle.expansion - 1) * phase) / 2;
      if (centerX + radius < 0 || centerY + radius < 0
        || centerX - radius > snapshot.width || centerY - radius > snapshot.height) continue;
      context.globalAlpha = alpha;
      context.fillStyle = circle.color || accent;
      context.beginPath();
      context.arc(centerX, centerY, radius, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  }
  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function tick(time: number) {
    frame = 0;
    if (closed || document.hidden || !layer.isConnected) return;
    if (time - previous >= 1000 / rule.framesPerSecond) {
      const snapshot = capture();
      if (snapshot.reduced) {
        paint(snapshot);
        return;
      }
      previous = time;
      paint(snapshot);
    }
    frame = requestAnimationFrame(tick);
  }
  function refresh() {
    stop();
    if (closed || !layer.isConnected) return;
    if (!canvas.isConnected) layer.append(canvas);
    accent = getComputedStyle(canvas).color;
    paint();
    previous = performance.now();
    if (!document.hidden && !capture().reduced) frame = requestAnimationFrame(tick);
  }
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
  return {
    refresh, stop,
    close() {
      closed = true;
      stop();
      observer.disconnect();
      canvas.remove();
      canvas.width = canvas.height = 1;
    },
  };
}
