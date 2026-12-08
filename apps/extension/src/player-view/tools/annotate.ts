/**
 * Drawing over the video: an SVG layer whose `viewBox` is the video frame, laid out like the video itself
 * (`meet` for fit, `slice` for fill) and transformed with it by Smart Zoom, so annotations stay on the picture
 * through resizes, zooms, fit changes and quality changes. Shapes live in picture coordinates (see
 * `@scrollkit/core` tools); each video keeps its own drawings and history for the session.
 */
import {
  type AnnotationHistory,
  constrainEnd,
  createAnnotationHistory,
  hitShape,
  isMeaningful,
  type Point,
  type Shape,
  type ShapeKind,
  type Size,
  shapePath,
  shapeStyle,
} from '@scrollkit/core';

export type DrawTool = ShapeKind | 'eraser';
export const DRAW_TOOL_NAMES: readonly DrawTool[] = ['pen', 'highlighter', 'arrow', 'rectangle', 'ellipse', 'eraser'];

const SVG = 'http://www.w3.org/2000/svg';
/** Videos whose drawings are kept while the player is open (oldest first out). */
const KEPT_VIDEOS = 30;
/** Freehand points closer than this (screen pixels) add nothing visible. */
const SAMPLE_DISTANCE = 1.5;
/** Reach of the eraser around the pointer, in screen pixels. */
const ERASER_REACH = 7;

export interface DrawStroke {
  /** Pointer position on the picture (0–1). */
  point: Point;
  /** Screen pixels per picture width at this moment (the picture's displayed width, zoom included). */
  pixelsPerPicture: number;
  /** Shift held: straight arrows at 45° steps, squares, circles. */
  constrain: boolean;
}

export interface Annotator {
  shapes(): readonly Shape[];
  history(): AnnotationHistory;
  /** The video on screen (its key) and its frame size; drawings of another video are put aside. */
  setClip(key: string | undefined): void;
  setMedia(media: Size, fill: boolean): void;
  tool(): DrawTool;
  setTool(tool: DrawTool): void;
  color(): string;
  setColor(value: string): void;
  /** Stroke width in screen pixels. */
  width(): number;
  setWidth(pixels: number): void;
  begin(stroke: DrawStroke): void;
  move(stroke: DrawStroke): void;
  /** Ends the stroke; true when it changed the drawings. */
  end(): boolean;
  cancel(): void;
  drawing(): boolean;
  undo(): boolean;
  redo(): boolean;
  clear(): boolean;
  /** Writes the shapes into an SVG element sized like `media` (the capture preview reuses this). */
  render(target?: SVGSVGElement, shapes?: readonly Shape[]): void;
}

export function createAnnotator(svg: SVGSVGElement, onChange: () => void): Annotator {
  const doc = svg.ownerDocument;
  const kept = new Map<string, AnnotationHistory>();
  let history = createAnnotationHistory();
  let media: Size = { width: 0, height: 0 };
  let fill = false;
  let tool: DrawTool = 'pen';
  let color = '#ff4d4f';
  let width = 4;
  let nextId = 1;
  let draft: Shape | undefined;
  let draftStart: Point | undefined;
  let draftPath: SVGPathElement | undefined;
  let erasing: Set<number> | undefined;
  let scale = 1;

  function pathFor(shape: Shape, owner: Document): SVGPathElement {
    const path = owner.createElementNS(SVG, 'path');
    const style = shapeStyle(shape, media);
    path.setAttribute('d', shapePath(shape, media));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', shape.color);
    path.setAttribute('stroke-width', String(Math.round(style.width * 100) / 100));
    path.setAttribute('stroke-linecap', style.cap);
    path.setAttribute('stroke-linejoin', 'round');
    if (style.opacity < 1) path.setAttribute('stroke-opacity', String(style.opacity));
    path.dataset.id = String(shape.id);
    return path;
  }

  function render(target = svg, shapes: readonly Shape[] = history.shapes()): void {
    const ready = media.width > 0 && media.height > 0;
    if (ready) target.setAttribute('viewBox', `0 0 ${media.width} ${media.height}`);
    target.setAttribute('preserveAspectRatio', `xMidYMid ${fill && target === svg ? 'slice' : 'meet'}`);
    const visible = shapes.filter(shape => !erasing?.has(shape.id) || target !== svg);
    target.replaceChildren(...(ready ? visible.map(shape => pathFor(shape, target.ownerDocument)) : []));
    if (target === svg && draft && ready) {
      draftPath = pathFor(draft, doc);
      svg.append(draftPath);
    }
  }

  function changed(): void {
    render();
    onChange();
  }

  function store(key: string | undefined): void {
    if (!key) return;
    kept.delete(key);
    kept.set(key, history);
    while (kept.size > KEPT_VIDEOS) {
      const oldest = kept.keys().next();
      if (oldest.done) break;
      kept.delete(oldest.value);
    }
  }

  let clipKey: string | undefined;

  function widthOnPicture(pixelsPerPicture: number): number {
    return pixelsPerPicture > 0 ? width / pixelsPerPicture : 0.004;
  }

  function move({ point, constrain }: DrawStroke): void {
    if (erasing) {
      const reach = scale > 0 ? (ERASER_REACH * media.width) / scale : ERASER_REACH;
      let found = false;
      for (const shape of history.shapes()) {
        if (!erasing.has(shape.id) && hitShape(shape, point, media, reach)) {
          erasing.add(shape.id);
          found = true;
        }
      }
      if (found) render();
      return;
    }
    if (!draft || !draftStart) return;
    if (draft.kind === 'pen' || draft.kind === 'highlighter') {
      const last = draft.points.at(-1);
      if (
        last &&
        Math.hypot((point.x - last.x) * scale, ((point.y - last.y) * scale * media.height) / media.width) < SAMPLE_DISTANCE
      ) {
        return;
      }
      draft.points.push(point);
    } else {
      draft.points = [draftStart, constrain ? constrainEnd(draft.kind, draftStart, point, media) : point];
    }
    if (draftPath) draftPath.setAttribute('d', shapePath(draft, media));
    else render();
  }

  function cancel(): void {
    draft = undefined;
    draftStart = undefined;
    draftPath = undefined;
    erasing = undefined;
    render();
  }

  return {
    shapes: () => history.shapes(),
    history: () => history,
    setClip(key) {
      if (key === clipKey) return;
      if (draft || erasing) cancel();
      if (history.shapes().length || history.canUndo()) store(clipKey);
      clipKey = key;
      history = (key && kept.get(key)) || createAnnotationHistory();
      changed();
    },
    setMedia(size, isFill) {
      if (size.width === media.width && size.height === media.height && isFill === fill) return;
      media = { width: size.width, height: size.height };
      fill = isFill;
      render();
    },
    tool: () => tool,
    setTool(value) {
      tool = value;
      onChange();
    },
    color: () => color,
    setColor(value) {
      color = value;
      onChange();
    },
    width: () => width,
    setWidth(pixels) {
      width = pixels;
      onChange();
    },
    begin({ point, pixelsPerPicture }) {
      if (!(media.width > 0)) return;
      scale = pixelsPerPicture;
      if (tool === 'eraser') {
        erasing = new Set();
        move({ point, pixelsPerPicture, constrain: false });
        return;
      }
      draftStart = point;
      draft = { id: nextId++, kind: tool, points: [point, point], color, width: widthOnPicture(pixelsPerPicture) };
      if (tool === 'pen' || tool === 'highlighter') draft.points = [point];
      render();
    },
    move,
    end() {
      if (erasing) {
        const ids = erasing;
        erasing = undefined;
        const removed = history.remove(ids);
        changed();
        return removed;
      }
      const shape = draft;
      draft = undefined;
      draftStart = undefined;
      draftPath = undefined;
      if (!shape || !isMeaningful(shape, media)) {
        render();
        return false;
      }
      history.add(shape);
      changed();
      return true;
    },
    cancel,
    drawing: () => Boolean(draft || erasing),
    undo() {
      const done = history.undo();
      if (done) changed();
      return done;
    },
    redo() {
      const done = history.redo();
      if (done) changed();
      return done;
    },
    clear() {
      const done = history.clear();
      if (done) changed();
      return done;
    },
    render,
  };
}
