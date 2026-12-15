import configuration from './bubble-background.json';
import { bubblePosition } from './bubble-motion';
import type { BubbleCircle } from './bubble-state';

interface Point { x: number, y: number }

export function createBubblePlacement(circles: BubbleCircle[], width: number, height: number, reduced = false) {
  const occupied = circles.filter((circle) => circle.time < circle.delay + circle.duration).map((circle) => {
    const phase = Math.max(0, Math.min(1, (circle.time - circle.delay) / circle.duration));
    const fading = !reduced && phase > 1 - circle.fade ? (1 - phase) / circle.fade : 1;
    return { ...bubblePosition(circle),
      radius: circle.diameter * (1 + (circle.expansion - 1) * phase) / 2, opacity: circle.opacity * fading };
  });
  const rule = configuration.placement;
  const cellSize = Math.max(1, Math.min(width, height) / rule.shortSideCells, Math.sqrt(width * height / rule.maxCells));
  function cost(point: Point, radius: number) {
    let total = 0;
    for (const circle of occupied) {
      const reach = circle.radius + radius + cellSize;
      const distance = Math.hypot(point.x - circle.x, point.y - circle.y);
      if (distance < reach) total += circle.opacity * (1 - distance / reach) ** 2;
    }
    return total;
  }
  return {
    cost,
    choose(minimum: Point, maximum: Point, radius: number, edge = false, random = Math.random): Point {
      const columns = Math.min(rule.maxCells, Math.max(1, Math.floor((maximum.x - minimum.x) / cellSize)));
      const rows = Math.min(Math.floor(rule.maxCells / columns), Math.max(1, Math.floor((maximum.y - minimum.y) / cellSize)));
      const cells: { minimum: Point, maximum: Point, weight: number }[] = [];
      let total = 0;
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          const left = minimum.x + (maximum.x - minimum.x) * column / columns;
          const right = minimum.x + (maximum.x - minimum.x) * (column + 1) / columns;
          const top = minimum.y + (maximum.y - minimum.y) * row / rows;
          const bottom = minimum.y + (maximum.y - minimum.y) * (row + 1) / rows;
          const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
          const band = Math.min((column + 0.5) / columns, 1 - (column + 0.5) / columns,
            (row + 0.5) / rows, 1 - (row + 0.5) / rows);
          const prior = edge && band < configuration.edgeBand ? 1 + configuration.edgeProbability / configuration.edgeBand : 1;
          const weight = prior / (1 + rule.pressure * cost(point, radius)) ** rule.exponent;
          total += weight;
          cells.push({ minimum: { x: left, y: top }, maximum: { x: right, y: bottom }, weight });
        }
      }
      let choice = random() * total;
      const selected = cells.find((cell) => {
        choice -= cell.weight;
        return choice < 0;
      }) || cells.at(-1)!;
      return { x: selected.minimum.x + random() * (selected.maximum.x - selected.minimum.x),
        y: selected.minimum.y + random() * (selected.maximum.y - selected.minimum.y) };
    },
  };
}
