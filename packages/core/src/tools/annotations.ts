/**
 * Annotations drawn over a video frame: the shape model, its outline as SVG path data (used both by the SVG layer
 * on screen and by `Path2D` when a capture is exported, so both always match), hit testing for the eraser and an
 * undo history. Coordinates are picture coordinates (0–1 on both axes, see `geometry.ts`); stroke widths are a
 * fraction of the picture's width. Nothing here knows the DOM or a platform.
 */
import type { Point, Size } from './geometry';

export type ShapeKind = 'pen' | 'highlighter' | 'arrow' | 'rectangle' | 'ellipse';
export const SHAPE_KINDS: readonly ShapeKind[] = ['pen', 'highlighter', 'arrow', 'rectangle', 'ellipse'];

export interface Shape {
  id: number;
  kind: ShapeKind;
  /** Freehand strokes keep every point; the other shapes keep their start and end. */
  points: Point[];
  color: string;
  /** Stroke width as a fraction of the picture width. */
  width: number;
}

export interface ShapeStyle {
  /** Stroke width in the pixels of the target size. */
  width: number;
  opacity: number;
  cap: 'round' | 'butt';
}

const HIGHLIGHTER_OPACITY = 0.38;
const HIGHLIGHTER_FACTOR = 3.2;

export function shapeStyle(shape: Shape, size: Size): ShapeStyle {
  const base = Math.max(0.5, shape.width * size.width);
  return shape.kind === 'highlighter'
    ? { width: base * HIGHLIGHTER_FACTOR, opacity: HIGHLIGHTER_OPACITY, cap: 'butt' }
    : { width: base, opacity: 1, cap: 'round' };
}

const round = (value: number) => Math.round(value * 100) / 100;
const pixel = (point: Point, size: Size): Point => ({ x: point.x * size.width, y: point.y * size.height });

/** Smooth freehand outline: quadratic curves through the midpoints of the sampled points. */
function freehand(points: Point[]): string {
  const [first] = points;
  if (!first) return '';
  if (points.length === 1) return `M${round(first.x)} ${round(first.y)}l0.01 0`;
  let path = `M${round(first.x)} ${round(first.y)}`;
  for (let index = 1; index < points.length - 1; index++) {
    const point = points[index];
    const next = points[index + 1];
    if (!point || !next) continue;
    path += `Q${round(point.x)} ${round(point.y)} ${round((point.x + next.x) / 2)} ${round((point.y + next.y) / 2)}`;
  }
  const last = points.at(-1) ?? first;
  return `${path}L${round(last.x)} ${round(last.y)}`;
}

/** Outline of a shape as SVG path data, in the pixels of `size` (the picture drawn at that size). */
export function shapePath(shape: Shape, size: Size): string {
  const points = shape.points.map(point => pixel(point, size));
  const start = points[0];
  const end = points.at(-1);
  if (!start || !end) return '';
  switch (shape.kind) {
    case 'pen':
    case 'highlighter':
      return freehand(points);
    case 'rectangle': {
      const [x1, x2] = [Math.min(start.x, end.x), Math.max(start.x, end.x)].map(round) as [number, number];
      const [y1, y2] = [Math.min(start.y, end.y), Math.max(start.y, end.y)].map(round) as [number, number];
      return `M${x1} ${y1}H${x2}V${y2}H${x1}Z`;
    }
    case 'ellipse': {
      const rx = round(Math.max(0.01, Math.abs(end.x - start.x) / 2));
      const ry = round(Math.max(0.01, Math.abs(end.y - start.y) / 2));
      const cx = round((start.x + end.x) / 2);
      const cy = round((start.y + end.y) / 2);
      return `M${round(cx - rx)} ${cy}A${rx} ${ry} 0 1 0 ${round(cx + rx)} ${cy}A${rx} ${ry} 0 1 0 ${round(cx - rx)} ${cy}Z`;
    }
    case 'arrow': {
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      const line = `M${round(start.x)} ${round(start.y)}L${round(end.x)} ${round(end.y)}`;
      if (length < 0.5) return line;
      const head = Math.min(length * 0.5, shapeStyle(shape, size).width * 3.2 + size.width * 0.012);
      const angle = Math.atan2(dy, dx);
      const wing = (side: number) => {
        const theta = angle + Math.PI + side * (Math.PI / 7);
        return `${round(end.x + head * Math.cos(theta))} ${round(end.y + head * Math.sin(theta))}`;
      };
      return `${line}M${wing(-1)}L${round(end.x)} ${round(end.y)}L${wing(1)}`;
    }
  }
}

/**
 * Shift-drag constraints, measured in pixels so they hold on any aspect ratio: arrows snap to 45° steps,
 * rectangles become squares and ellipses circles.
 */
export function constrainEnd(kind: ShapeKind, start: Point, end: Point, size: Size): Point {
  if (!(size.width > 0 && size.height > 0)) return end;
  const dx = (end.x - start.x) * size.width;
  const dy = (end.y - start.y) * size.height;
  if (kind === 'arrow') {
    const length = Math.hypot(dx, dy);
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    return { x: start.x + (length * Math.cos(angle)) / size.width, y: start.y + (length * Math.sin(angle)) / size.height };
  }
  if (kind === 'rectangle' || kind === 'ellipse') {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: start.x + (Math.sign(dx || 1) * side) / size.width, y: start.y + (Math.sign(dy || 1) * side) / size.height };
  }
  return end;
}

function segmentDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0;
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

/** Pixel polyline following a shape's outline (ellipses are sampled), for hit testing. */
function outline(shape: Shape, size: Size): Point[] {
  const points = shape.points.map(point => pixel(point, size));
  const start = points[0];
  const end = points.at(-1);
  if (!start || !end) return [];
  if (shape.kind === 'rectangle') {
    return [start, { x: end.x, y: start.y }, end, { x: start.x, y: end.y }, start];
  }
  if (shape.kind === 'ellipse') {
    const cx = (start.x + end.x) / 2;
    const cy = (start.y + end.y) / 2;
    const rx = Math.abs(end.x - start.x) / 2;
    const ry = Math.abs(end.y - start.y) / 2;
    return Array.from({ length: 49 }, (_, step) => {
      const angle = (step / 48) * Math.PI * 2;
      return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
    });
  }
  if (shape.kind === 'arrow') return [start, end];
  return points;
}

/** True when `point` (picture coordinates) touches the shape's stroke, with `tolerance` extra pixels of `size`. */
export function hitShape(shape: Shape, point: Point, size: Size, tolerance = 4): boolean {
  const target = pixel(point, size);
  const reach = shapeStyle(shape, size).width / 2 + tolerance;
  const line = outline(shape, size);
  if (line.length === 1) return Math.hypot(target.x - (line[0]?.x ?? 0), target.y - (line[0]?.y ?? 0)) <= reach;
  for (let index = 1; index < line.length; index++) {
    const a = line[index - 1];
    const b = line[index];
    if (a && b && segmentDistance(target, a, b) <= reach) return true;
  }
  return false;
}

/** A shape too small to mean anything (a click with a shape tool): not kept. */
export function isMeaningful(shape: Shape, size: Size): boolean {
  if (shape.kind === 'pen' || shape.kind === 'highlighter') return shape.points.length > 0;
  const start = shape.points[0];
  const end = shape.points.at(-1);
  if (!start || !end) return false;
  return Math.hypot((end.x - start.x) * size.width, (end.y - start.y) * size.height) >= 4;
}

/** Undoable list of shapes. Every change is one step: a shape added, shapes erased, everything cleared. */
export interface AnnotationHistory {
  shapes(): readonly Shape[];
  add(shape: Shape): void;
  remove(ids: ReadonlySet<number>): boolean;
  clear(): boolean;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
}

const HISTORY_LIMIT = 100;

export function createAnnotationHistory(): AnnotationHistory {
  let past: (readonly Shape[])[] = [];
  let future: (readonly Shape[])[] = [];
  let current: readonly Shape[] = [];
  const commit = (next: readonly Shape[]) => {
    past.push(current);
    if (past.length > HISTORY_LIMIT) past = past.slice(-HISTORY_LIMIT);
    future = [];
    current = next;
  };
  return {
    shapes: () => current,
    add(shape) {
      commit([...current, shape]);
    },
    remove(ids) {
      const next = current.filter(shape => !ids.has(shape.id));
      if (next.length === current.length) return false;
      commit(next);
      return true;
    },
    clear() {
      if (!current.length) return false;
      commit([]);
      return true;
    },
    undo() {
      const previous = past.pop();
      if (!previous) return false;
      future.push(current);
      current = previous;
      return true;
    },
    redo() {
      const next = future.pop();
      if (!next) return false;
      past.push(current);
      current = next;
      return true;
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
  };
}
