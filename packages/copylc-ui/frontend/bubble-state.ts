import configuration from './bubble-background.json';
import { validWaveState, WaveState } from './wave-state';

export const bubbleStorageKey = 'copylc-ui/bubble-background';
export const bubbleSessionKey = 'copylc-ui/bubble-session';
export interface BubblePreferences {
  enabled: boolean;
  theme: 'bubbles' | 'ripples' | 'waves';
  colors: string[];
  size: number;
  speed: number;
  density: number;
}
export const bubbleDefaults: BubblePreferences = {
  enabled: true, theme: 'bubbles', colors: [],
  size: configuration.size.default,
  speed: configuration.speed.default,
  density: configuration.density.default,
};
export const isBubbleHex = (value: unknown): value is string => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
export function multiplierSliderPosition(value: number): number {
  const rule = configuration.speed;
  const slider = configuration.multiplierSlider;
  return value <= rule.default
    ? slider.min + (value - rule.min) / (rule.default - rule.min) * (slider.midpoint - slider.min)
    : slider.midpoint + (value - rule.default) / (rule.max - rule.default) * (slider.max - slider.midpoint);
}
export function multiplierSliderValue(position: number): number {
  const rule = configuration.speed;
  const slider = configuration.multiplierSlider;
  const value = position <= slider.midpoint
    ? rule.min + (position - slider.min) / (slider.midpoint - slider.min) * (rule.default - rule.min)
    : rule.default + (position - slider.midpoint) / (slider.max - slider.midpoint) * (rule.max - rule.default);
  return Number((Math.round(value / rule.step) * rule.step).toFixed(2));
}
export function normalizeBubblePreferences(value: unknown): BubblePreferences {
  const source = value && typeof value === 'object' ? value as Partial<BubblePreferences> & { maxDiameter?: unknown } : {};
  const number = (input: unknown, min: number, max: number, fallback: number) => (
    typeof input === 'number' && Number.isFinite(input) ? Math.min(max, Math.max(min, input)) : fallback
  );
  const legacySize = number(source.maxDiameter, configuration.diameter.min, configuration.diameter.max, configuration.diameter.max)
    / configuration.diameter.max;
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : bubbleDefaults.enabled,
    theme: source.theme === 'ripples' || source.theme === 'waves' ? source.theme : 'bubbles',
    colors: Array.isArray(source.colors) ? source.colors.filter(isBubbleHex).slice(0, configuration.maxColors) : [],
    size: number(source.size, configuration.size.min, configuration.size.max, Math.max(configuration.size.min, legacySize)),
    speed: number(source.speed, configuration.speed.min, configuration.speed.max, bubbleDefaults.speed),
    density: number(source.density, configuration.density.min, configuration.density.max, bubbleDefaults.density),
  };
}
export function effectiveBackgroundSize(preferences: BubblePreferences): number {
  return preferences.size;
}
export function backgroundDiameterRange(preferences: BubblePreferences) {
  const rule = preferences.theme === 'ripples' ? configuration.ripple.diameter : configuration.diameter;
  const size = effectiveBackgroundSize(preferences);
  return { min: rule.min * size, max: rule.max * size };
}
export function readBubblePreferences(): BubblePreferences {
  try { return normalizeBubblePreferences(JSON.parse(localStorage.getItem(bubbleStorageKey) || 'null')); } catch {
    return normalizeBubblePreferences(null);
  }
}

export interface BubblePoint { x: number, y: number, offset: number }
export interface BubbleCircle {
  id: string;
  diameter: number;
  expansion: number;
  color: string | null;
  opacity: number;
  duration: number;
  delay: number;
  fade: number;
  path: BubblePoint[];
  sway?: { amplitude: number, phase: number, cycles: number };
  time: number;
}
export interface BubbleSnapshot {
  version: number;
  width: number;
  height: number;
  preferences: BubblePreferences;
  reduced: boolean;
  circles: BubbleCircle[];
  wave?: WaveState;
}
export function validateBubbleSnapshot(value: unknown, preferences: BubblePreferences): BubbleSnapshot | null {
  try {
    const snapshot = value as BubbleSnapshot;
    if (!snapshot || snapshot.version !== configuration.sessionVersion
      || JSON.stringify(snapshot.preferences) !== JSON.stringify(preferences)
      || typeof snapshot.reduced !== 'boolean'
      || !Number.isFinite(snapshot.width) || !Number.isFinite(snapshot.height)
      || snapshot.width <= 0 || snapshot.height <= 0
      || !Array.isArray(snapshot.circles)) return null;
    if (preferences.theme === 'waves') return snapshot.circles.length === 0 && validWaveState(snapshot.wave) ? snapshot : null;
    const shortest = Math.min(snapshot.width, snapshot.height);
    const ripple = preferences.theme === 'ripples';
    const diameter = backgroundDiameterRange(preferences);
    const speed = ripple ? preferences.speed : 1;
    const ids = new Set<string>();
    for (const circle of snapshot.circles) {
      if (!circle || typeof circle.id !== 'string' || circle.id.length > 80 || ids.has(circle.id)
        || ![circle.diameter, circle.expansion, circle.opacity, circle.duration, circle.delay, circle.fade, circle.time].every(Number.isFinite)
        || circle.diameter < shortest * diameter.min - 0.01
        || circle.diameter > shortest * diameter.max + 0.01
        || (ripple ? circle.expansion < configuration.ripple.expansion.min || circle.expansion > configuration.ripple.expansion.max
          : circle.expansion !== 1)
        || circle.opacity < 0 || circle.opacity > 1 - configuration.transparency.min
        || circle.duration <= 0 || (ripple && circle.duration < configuration.lifetimeSeconds.min * 1000 / speed)
        || circle.duration > configuration.lifetimeSeconds.max * 1000 / speed
        || circle.delay < 0 || circle.delay > configuration.initialDelaySeconds * 1000
        || circle.fade <= 0 || circle.fade >= 0.5 || circle.time < 0 || circle.time > circle.duration + circle.delay
        || (circle.color !== null && (!isBubbleHex(circle.color) || !preferences.colors.includes(circle.color)))
        || !Array.isArray(circle.path) || circle.path.length < 2 || circle.path.length > configuration.maxTrajectoryPoints) return null;
      ids.add(circle.id);
      let previous = -1;
      const inset = ripple ? 0 : circle.diameter / 2 * configuration.radiusInset;
      for (const point of circle.path) {
        if (![point.x, point.y, point.offset].every(Number.isFinite) || point.offset < previous || point.offset > 1
          || point.x < inset - 0.01 || point.x > snapshot.width - inset + 0.01
          || point.y < inset - 0.01 || point.y > snapshot.height - inset + 0.01) return null;
        previous = point.offset;
      }
      if (circle.path[0].offset !== 0 || circle.path.at(-1).offset !== 1) return null;
      if (ripple) {
        if (circle.sway !== undefined) return null;
        if (circle.path.some((point) => point.x !== circle.path[0].x || point.y !== circle.path[0].y)) return null;
      } else {
        const sway = circle.sway;
        if (sway) {
          const rule = configuration.bubbleMotion;
          const distance = circle.path[0].y - circle.path.at(-1).y;
          const diameters = distance / (circle.diameter * sway.cycles);
          if (![sway.amplitude, sway.phase, sway.cycles].every(Number.isFinite) || sway.cycles <= 0
            || sway.amplitude < circle.diameter * rule.amplitudeRatio.min - 0.01
            || sway.amplitude > circle.diameter * rule.amplitudeRatio.max + 0.01
            || sway.phase < 0 || sway.phase > Math.PI
            || diameters < rule.diametersPerCycle.min - 0.0001 || diameters > rule.diametersPerCycle.max + 0.0001
            || circle.path.some((point) => point.x !== circle.path[0].x
              || point.x < sway.amplitude - 0.01 || point.x > snapshot.width - sway.amplitude + 0.01)) return null;
        } else if (circle.sway !== undefined) return null;
        if (circle.path[0].y < snapshot.height * configuration.spawnMinYRatio - 0.01) return null;
        for (let index = 1; index < circle.path.length; index++) {
          const deltaX = circle.path[index].x - circle.path[index - 1].x;
          const deltaY = circle.path[index - 1].y - circle.path[index].y;
          if (deltaY <= 0 || deltaX !== 0) return null;
        }
      }
    }
    return snapshot;
  } catch { return null; }
}
export function readBubbleSnapshot(preferences: BubblePreferences): BubbleSnapshot | null {
  try {
    return validateBubbleSnapshot(JSON.parse(sessionStorage.getItem(bubbleSessionKey) || 'null'), preferences);
  } catch { return null; }
}
