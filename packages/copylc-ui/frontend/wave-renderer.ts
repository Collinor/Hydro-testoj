import configuration from './bubble-background.json';
import type { BubbleSnapshot } from './bubble-state';
import { waveGeometry, waveGrid, waveOpacity, waveRotation } from './wave-state';

export function drawWaveBackground(context: CanvasRenderingContext2D, snapshot: BubbleSnapshot, accent: string) {
  const { wave, width, height, preferences } = snapshot;
  if (!wave) return;
  const grid = waveGrid(width, height, preferences.density);
  const longest = Math.max(width, height);
  const offsetX = wave.offsetX * longest;
  const offsetY = wave.offsetY * longest;
  const radius = grid.diameter / 2;
  const maximumRadius = radius * configuration.wave.peakDiameterScale;
  const angle = waveRotation(wave).angle;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const pivotX = width / 2;
  const pivotY = height / 2;
  const corners = [[-maximumRadius, -maximumRadius], [width + maximumRadius, -maximumRadius],
    [-maximumRadius, height + maximumRadius], [width + maximumRadius, height + maximumRadius]]
    .map(([pointX, pointY]) => ({ x: pivotX + (pointX - pivotX) * cosine + (pointY - pivotY) * sine,
      y: pivotY - (pointX - pivotX) * sine + (pointY - pivotY) * cosine }));
  const minimumX = Math.min(...corners.map((point) => point.x));
  const maximumX = Math.max(...corners.map((point) => point.x));
  const minimumY = Math.min(...corners.map((point) => point.y));
  const maximumY = Math.max(...corners.map((point) => point.y));
  const fronts = wave.fronts.map((front) => {
    const geometry = waveGeometry(front, width, height, maximumRadius);
    const phase = (wave.time - front.startedAt) / (configuration.wave.sweepSeconds * 1000);
    return { ...geometry, radius: geometry.nearest - geometry.band / 2
      + (geometry.farthest - geometry.nearest + geometry.band) * phase };
  });
  const colors = preferences.colors.length ? preferences.colors : [accent];
  for (let row = Math.ceil((minimumY - offsetY) / grid.rowHeight); row * grid.rowHeight + offsetY <= maximumY; row++) {
    const pointY = row * grid.rowHeight + offsetY;
    const stagger = (row & 1) * grid.spacing / 2;
    for (let column = Math.ceil((minimumX - offsetX - stagger) / grid.spacing);
      column * grid.spacing + offsetX + stagger <= maximumX; column++) {
      const pointX = column * grid.spacing + offsetX + stagger;
      const centerX = pivotX + (pointX - pivotX) * cosine - (pointY - pivotY) * sine;
      const centerY = pivotY + (pointX - pivotX) * sine + (pointY - pivotY) * cosine;
      const outside = Math.hypot(Math.max(0, -centerX, centerX - width), Math.max(0, -centerY, centerY - height));
      if (outside >= maximumRadius) continue;
      let alpha = configuration.wave.baseAlpha;
      for (const front of fronts) {
        alpha = Math.max(alpha, waveOpacity(Math.hypot(centerX - front.centerX, centerY - front.centerY), front.radius, front.band));
      }
      const intensity = (alpha - configuration.wave.baseAlpha) / (configuration.wave.peakAlpha - configuration.wave.baseAlpha);
      const actualRadius = radius * (1 + (configuration.wave.peakDiameterScale - 1) * intensity);
      if (outside >= actualRadius) continue;
      context.globalAlpha = alpha;
      context.fillStyle = colors[((column + row) % colors.length + colors.length) % colors.length];
      context.beginPath();
      context.arc(centerX, centerY, actualRadius, 0, Math.PI * 2);
      context.fill();
    }
  }
  context.globalAlpha = 1;
}
