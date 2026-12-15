import configuration from './bubble-background.json';
import type { BubbleCircle } from './bubble-state';

export function bubbleRiseSpeed(diameter: number, minimum: number, maximum: number) {
  const phase = maximum > minimum ? Math.max(0, Math.min(1, (diameter - minimum) / (maximum - minimum))) : 0;
  const rule = configuration.bubbleMotion.riseDiametersPerSecond;
  return diameter * (rule.max + (rule.min - rule.max) * phase);
}

export function bubblePosition(circle: BubbleCircle) {
  const phase = Math.max(0, Math.min(1, (circle.time - circle.delay) / circle.duration));
  const index = circle.path.findIndex((point) => point.offset >= phase);
  const after = circle.path[Math.max(0, index)];
  const before = circle.path[Math.max(0, index - 1)];
  const fraction = after.offset === before.offset ? 0 : (phase - before.offset) / (after.offset - before.offset);
  const sway = circle.sway;
  return { x: before.x + (after.x - before.x) * fraction
    + (sway ? sway.amplitude * Math.sin(Math.PI * 2 * sway.cycles * phase + sway.phase) : 0),
  y: before.y + (after.y - before.y) * fraction };
}
