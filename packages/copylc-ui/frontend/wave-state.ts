import configuration from './bubble-background.json';

export interface WaveFront { side: number, position: number, distance: number, startedAt: number }
export interface WaveRotation {
  startedAt: number;
  duration: number;
  fromAngle: number;
  fromVelocity: number;
  toAngle: number;
  nextAt: number;
  serial: number;
}
export interface WaveState {
  seed: number;
  time: number;
  emissionTime?: number;
  offsetX: number;
  offsetY: number;
  nextWave: number;
  serial: number;
  fronts: WaveFront[];
  rotation?: WaveRotation;
  rotationTime?: number;
}
const rule = configuration.wave;
const wrap = (value: number, period: number) => ((value % period) + period) % period;
function noise(seed: number, index: number) {
  let value = Math.imul(seed ^ index, 0x45D9F3B);
  value = Math.imul(value ^ (value >>> 16), 0x45D9F3B);
  return ((value ^ (value >>> 16)) >>> 0) / 0x100000000;
}
function interval(seed: number, serial: number) {
  return (rule.intervalSeconds.min + noise(seed, serial * 4) * (rule.intervalSeconds.max - rule.intervalSeconds.min)) * 1000;
}
function rotationInterval(seed: number, serial: number) {
  const range = rule.rotation.intervalSeconds;
  return (range.min + noise(seed ^ 0x9E3779B9, serial * 3) * (range.max - range.min)) * 1000;
}
function createRotation(seed: number): WaveRotation {
  return { startedAt: 0, duration: 0, fromAngle: 0, fromVelocity: 0, toAngle: 0, nextAt: rotationInterval(seed, 0), serial: 0 };
}
export function createWaveState(seed = Math.floor(Math.random() * 0x100000000)): WaveState {
  return { seed, time: 0, emissionTime: 0, rotationTime: 0, offsetX: 0, offsetY: 0, nextWave: interval(seed, 0),
    serial: 0, fronts: [], rotation: createRotation(seed) };
}
export function waveRotation(state: WaveState, time = state.rotationTime ?? state.time) {
  const rotation = state.rotation;
  if (!rotation || !rotation.duration) return { angle: rotation?.toAngle ?? 0, velocity: 0 };
  const phase = Math.max(0, Math.min(1, (time - rotation.startedAt) / rotation.duration));
  const delta = rotation.toAngle - rotation.fromAngle;
  return {
    angle: rotation.fromAngle + delta * (3 * phase ** 2 - 2 * phase ** 3)
      + rotation.fromVelocity * rotation.duration * (phase ** 3 - 2 * phase ** 2 + phase),
    velocity: delta * (6 * phase - 6 * phase ** 2) / rotation.duration
      + rotation.fromVelocity * (3 * phase ** 2 - 4 * phase + 1),
  };
}
export function waveGrid(width: number, height: number, density: number) {
  const diameter = Math.max(width, height) / rule.diameterDivisor / Math.sqrt(density);
  const spacing = diameter * rule.spacingRatio;
  return { diameter, spacing, rowHeight: spacing * Math.sqrt(3) / 2 };
}
export function waveVelocity(seed: number, time: number) {
  const segment = Math.floor(time / (rule.directionSeconds * 1000));
  const phase = Math.min(1, (time - segment * rule.directionSeconds * 1000) / (rule.turnSeconds * 1000));
  const blend = phase ** 2 * (3 - 2 * phase);
  const before = noise(seed, segment - 1) * Math.PI * 2;
  const after = noise(seed, segment) * Math.PI * 2;
  return { x: Math.cos(before) * (1 - blend) + Math.cos(after) * blend,
    y: Math.sin(before) * (1 - blend) + Math.sin(after) * blend };
}
export function advanceWaveState(source: WaveState, elapsed: number, density: number, colorCount = 1, generationSpeed = 1): WaveState {
  const state = { ...source, fronts: [...source.fronts] };
  const target = state.time + Math.max(0, elapsed);
  const emissionStart = source.emissionTime ?? source.time;
  state.emissionTime = emissionStart + Math.max(0, elapsed) * generationSpeed;
  state.rotationTime = (source.rotationTime ?? source.time) + Math.max(0, elapsed);
  state.rotation ??= createRotation(state.seed);
  while (state.rotation.nextAt <= state.rotationTime) {
    const startedAt = state.rotation.nextAt;
    const current = waveRotation(state, startedAt);
    const serial = state.rotation.serial + 1;
    const range = rule.rotation.durationSeconds;
    const fromAngle = wrap(current.angle + Math.PI, Math.PI * 2) - Math.PI;
    state.rotation = { startedAt, serial, fromAngle, fromVelocity: current.velocity,
      toAngle: fromAngle + (noise(state.seed ^ 0x9E3779B9, serial * 3 + 2) * 2 - 1) * rule.rotation.maxDegrees * Math.PI / 180,
      duration: (range.min + noise(state.seed ^ 0x9E3779B9, serial * 3 + 1) * (range.max - range.min)) * 1000,
      nextAt: startedAt + rotationInterval(state.seed, serial) };
  }
  const segmentDuration = rule.directionSeconds * 1000;
  const transition = rule.turnSeconds * 1000;
  const integral = (time: number) => {
    const phase = Math.min(1, time / transition);
    return transition * (phase ** 3 - phase ** 4 / 2) + Math.max(0, time - transition);
  };
  while (state.time < target) {
    const segment = Math.floor(state.time / segmentDuration);
    const start = state.time - segment * segmentDuration;
    const duration = Math.min(target - state.time, segmentDuration - start);
    const blend = integral(start + duration) - integral(start);
    const before = waveVelocity(state.seed, segment * segmentDuration);
    const after = waveVelocity(state.seed, segment * segmentDuration + transition);
    state.offsetX += (before.x * (duration - blend) + after.x * blend) / (1000 * rule.travelDivisor);
    state.offsetY += (before.y * (duration - blend) + after.y * blend) / (1000 * rule.travelDivisor);
    state.time += duration;
  }
  const grid = waveGrid(1, 1, density);
  state.offsetX = wrap(state.offsetX, grid.spacing * Math.max(1, colorCount));
  state.offsetY = wrap(state.offsetY, grid.rowHeight * 2 * Math.max(1, colorCount));
  while (state.nextWave <= state.emissionTime) {
    const serial = state.serial * 4;
    const startedAt = source.time + (state.nextWave - emissionStart) / generationSpeed;
    if (startedAt + rule.sweepSeconds * 1000 > target) {
      state.fronts.push({ side: Math.floor(noise(state.seed, serial + 1) * 4),
        position: noise(state.seed, serial + 2), distance: rule.centerDistance.min
          + noise(state.seed, serial + 3) * (rule.centerDistance.max - rule.centerDistance.min), startedAt });
    }
    state.serial++;
    state.nextWave += interval(state.seed, state.serial);
  }
  state.fronts = state.fronts.filter((front) => front.startedAt + rule.sweepSeconds * 1000 > target);
  return state;
}
export function waveGeometry(front: WaveFront, width: number, height: number, padding = 0) {
  const longest = Math.max(width, height);
  const distance = front.distance * Math.min(width, height);
  const centerX = front.side === 0 ? -distance : front.side === 1 ? width + distance : front.position * width;
  const centerY = front.side === 2 ? -distance : front.side === 3 ? height + distance : front.position * height;
  const nearest = Math.hypot(Math.max(0, -padding - centerX, centerX - width - padding),
    Math.max(0, -padding - centerY, centerY - height - padding));
  const farthest = Math.max(...[[-padding, -padding], [width + padding, -padding],
    [-padding, height + padding], [width + padding, height + padding]]
    .map(([pointX, pointY]) => Math.hypot(pointX - centerX, pointY - centerY)));
  return { centerX, centerY, nearest, farthest, band: longest * rule.bandRatio };
}
export function waveOpacity(distance: number, radius: number, band: number) {
  const phase = Math.min(1, Math.abs(distance - radius) / (band / 2));
  const blend = 1 - phase ** 2 * (3 - 2 * phase);
  return rule.baseAlpha + (rule.peakAlpha - rule.baseAlpha) * blend;
}
function validRotation(rotation: WaveRotation, time: number) {
  return [rotation.startedAt, rotation.duration, rotation.fromAngle, rotation.fromVelocity, rotation.toAngle,
    rotation.nextAt, rotation.serial].every(Number.isFinite)
    && rotation.startedAt >= 0 && rotation.startedAt <= time && rotation.nextAt > time
    && Number.isInteger(rotation.serial) && rotation.serial >= 0
    && rotation.nextAt - rotation.startedAt >= rule.rotation.intervalSeconds.min * 1000
    && rotation.nextAt - rotation.startedAt <= rule.rotation.intervalSeconds.max * 1000
    && Math.abs(rotation.toAngle - rotation.fromAngle) <= rule.rotation.maxDegrees * Math.PI / 180 + 1e-12
    && (rotation.serial === 0 ? rotation.duration === 0 && rotation.startedAt === 0 && rotation.fromAngle === 0
      && rotation.fromVelocity === 0 && rotation.toAngle === 0
      : rotation.duration >= rule.rotation.durationSeconds.min * 1000 && rotation.duration <= rule.rotation.durationSeconds.max * 1000);
}
export function validWaveState(value: unknown): value is WaveState {
  const state = value as WaveState;
  return Boolean(state && Number.isInteger(state.seed) && state.seed >= 0 && state.seed < 0x100000000
    && [state.time, state.offsetX, state.offsetY, state.nextWave, state.serial].every(Number.isFinite)
    && state.time >= 0 && state.nextWave > (state.emissionTime ?? state.time) && Number.isInteger(state.serial) && state.serial >= 0
    && (state.emissionTime === undefined || (Number.isFinite(state.emissionTime) && state.emissionTime >= 0))
    && state.offsetX >= 0
    && state.offsetX < rule.spacingRatio / rule.diameterDivisor / Math.sqrt(configuration.density.min) * configuration.maxColors
    && state.offsetY >= 0
    && state.offsetY < rule.spacingRatio / rule.diameterDivisor / Math.sqrt(configuration.density.min) * Math.sqrt(3) * configuration.maxColors
    && (state.rotationTime === undefined || (Number.isFinite(state.rotationTime) && state.rotationTime >= 0))
    && (state.rotation === undefined || (state.rotation && validRotation(state.rotation, state.rotationTime ?? state.time)))
    && Array.isArray(state.fronts) && state.fronts.every((front) => front && Number.isInteger(front.side)
      && front.side >= 0 && front.side <= 3 && Number.isFinite(front.position) && front.position >= 0 && front.position <= 1
      && Number.isFinite(front.distance) && front.distance >= rule.centerDistance.min && front.distance <= rule.centerDistance.max
      && Number.isFinite(front.startedAt) && front.startedAt >= 0 && front.startedAt <= state.time
      && front.startedAt + rule.sweepSeconds * 1000 > state.time));
}
