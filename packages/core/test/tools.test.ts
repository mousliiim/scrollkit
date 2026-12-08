import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  clampRegion,
  clampView,
  constrainEnd,
  createAnnotationHistory,
  fromPicture,
  hitShape,
  IDENTITY_VIEW,
  isMeaningful,
  MAX_ZOOM,
  panView,
  pictureRect,
  regionPixels,
  type Shape,
  shapePath,
  toPicture,
  viewAtFocus,
  viewFocus,
  visibleBounds,
  visibleRegion,
  zoomAround,
} from '../src/tools';

const close = (actual: number, expected: number, message?: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ''} ${actual} ≠ ${expected}`);

const WIDE_BOX = { width: 1000, height: 500 };
const setup = (media: { width: number; height: number }, fit: 'contain' | 'fill' = 'contain', box = WIDE_BOX) => {
  const picture = pictureRect(box, media, fit);
  return { box, picture, bounds: visibleBounds(box, picture) };
};

test('the picture is letterboxed or cropped like object-fit', () => {
  assert.deepEqual(pictureRect(WIDE_BOX, { width: 1280, height: 720 }, 'contain'), {
    x: (1000 - 888.8888888888889) / 2,
    y: 0,
    width: 888.8888888888889,
    height: 500,
  });
  const tall = pictureRect(WIDE_BOX, { width: 720, height: 1280 }, 'contain');
  close(tall.height, 500);
  close(tall.width, 281.25);
  close(tall.x, 359.375);
  const filled = pictureRect(WIDE_BOX, { width: 720, height: 1280 }, 'fill');
  close(filled.width, 1000);
  assert.ok(filled.y < 0, 'fill crops above and below');
  assert.deepEqual(visibleBounds(WIDE_BOX, filled), { x: 0, y: 0, width: 1000, height: 500 });
  // Before metadata: the box itself.
  assert.deepEqual(pictureRect(WIDE_BOX, { width: 0, height: 0 }, 'contain'), { x: 0, y: 0, width: 1000, height: 500 });
});

test('zooming keeps the point under the pointer still, at the center and away from the edges', () => {
  const { box, picture, bounds } = setup({ width: 1920, height: 960 });
  for (const point of [
    { x: 500, y: 250 },
    { x: 320, y: 180 },
    { x: 700, y: 330 },
  ]) {
    const before = toPicture(point, IDENTITY_VIEW, picture);
    const view = zoomAround(IDENTITY_VIEW, point, 2, box, bounds);
    const after = toPicture(point, view, picture);
    close(after.x, before.x, 'x');
    close(after.y, before.y, 'y');
    const deeper = zoomAround(view, point, 5, box, bounds);
    close(toPicture(point, deeper, picture).x, before.x, 'x at 5×');
  }
});

test('near an edge the zoom stops at the picture instead of opening an empty band', () => {
  const { box, picture, bounds } = setup({ width: 2000, height: 1000 });
  const view = zoomAround(IDENTITY_VIEW, { x: 2, y: 3 }, 3, box, bounds);
  close(toPicture({ x: 2, y: 3 }, view, picture).x, 0.002, 'the corner point stays under the pointer');
  assert.ok(view.x <= 0 && view.y <= 0, 'no band opens');
  // On a black bar beside a 16:9 picture, the zoom lands on the picture's edge, not on the bar.
  const letterboxed = setup({ width: 1920, height: 1080 });
  const onBar = zoomAround(IDENTITY_VIEW, { x: 10, y: 250 }, 3, letterboxed.box, letterboxed.bounds);
  close(fromPicture({ x: 0, y: 0.5 }, onBar, letterboxed.picture).x, 0);
  const corner = zoomAround(IDENTITY_VIEW, { x: 999, y: 499 }, 3, box, bounds);
  close(toPicture({ x: 999, y: 499 }, corner, picture).x, 0.999, 'the far corner stays under the pointer');
  // The picture still covers the whole box.
  const topLeft = fromPicture({ x: 0, y: 0 }, corner, picture);
  const bottomRight = fromPicture({ x: 1, y: 1 }, corner, picture);
  assert.ok(topLeft.x <= 0 && topLeft.y <= 0 && bottomRight.x >= 1000 && bottomRight.y >= 500);
});

test('a vertical video zoomed in a wide box keeps the pointed point near its edge, without a jump', () => {
  const { box, picture, bounds } = setup({ width: 720, height: 1280 });
  // The picture is 281px wide in a 1000px box; at 2× (562px) it may overhang a side by half its width.
  for (const x of [picture.x + 4, picture.x + picture.width / 2, picture.x + picture.width - 4]) {
    const point = { x, y: 250 };
    const before = toPicture(point, IDENTITY_VIEW, picture);
    const view = zoomAround(IDENTITY_VIEW, point, 2, box, bounds);
    close(toPicture(point, view, picture).x, before.x, `x from ${x}`);
    close(toPicture(point, view, picture).y, before.y, `y from ${x}`);
  }
  const view = zoomAround(IDENTITY_VIEW, { x: 500, y: 250 }, 2, box, bounds);
  // Dragged sideways, it stops with half of it still on screen.
  close(fromPicture({ x: 0, y: 0 }, panView(view, 5000, 0, box, bounds), picture).x, 1000 - picture.width);
  close(fromPicture({ x: 1, y: 0 }, panView(view, -5000, 0, box, bounds), picture).x, picture.width);
  // Growing past the box's width, the allowed overhang shrinks to nothing: no jump, then it covers the box.
  let previous = zoomAround(IDENTITY_VIEW, { x: picture.x + picture.width - 4, y: 250 }, 2, box, bounds);
  for (let scale = 2.1; scale <= 5; scale += 0.1) {
    const next = zoomAround(previous, { x: picture.x + picture.width - 4, y: 250 }, scale, box, bounds);
    assert.ok(Math.abs(next.x - previous.x) < 120, `no jump at ${scale.toFixed(1)}×`);
    previous = next;
  }
  assert.ok(fromPicture({ x: 0, y: 0 }, previous, picture).x <= 0 && fromPicture({ x: 1, y: 0 }, previous, picture).x >= 1000);
});

test('square videos and fill framing', () => {
  const square = setup({ width: 720, height: 720 }, 'contain', { width: 600, height: 600 });
  const view = zoomAround(IDENTITY_VIEW, { x: 300, y: 300 }, 4, square.box, square.bounds);
  close(view.x, 300 - 4 * 300);
  const filled = setup({ width: 720, height: 1280 }, 'fill');
  const zoomed = zoomAround(IDENTITY_VIEW, { x: 500, y: 250 }, 2, filled.box, filled.bounds);
  const visible = visibleRegion(zoomed, filled.box, filled.picture);
  assert.ok(visible.width < 0.51 && visible.height < 0.3, 'fill shows a cropped part, zoom a smaller one');
});

test('scale limits, reset and panning bounds', () => {
  const { box, bounds } = setup({ width: 1000, height: 500 });
  assert.equal(zoomAround(IDENTITY_VIEW, { x: 10, y: 10 }, 99, box, bounds).scale, MAX_ZOOM);
  assert.deepEqual(zoomAround({ scale: 3, x: -100, y: -100 }, { x: 10, y: 10 }, 1.01, box, bounds), IDENTITY_VIEW);
  assert.deepEqual(clampView({ scale: Number.NaN, x: 5, y: 5 }, box, bounds), IDENTITY_VIEW);
  const view = zoomAround(IDENTITY_VIEW, { x: 500, y: 250 }, 2, box, bounds);
  const panned = panView(view, 10_000, -10_000, box, bounds);
  assert.equal(panned.x, 0);
  close(panned.y, 500 - 2 * 500);
  assert.deepEqual(panView(IDENTITY_VIEW, 40, 40, box, bounds), IDENTITY_VIEW, 'no panning without zoom');
});

test('a zoom described by its focus survives a resize of the box', () => {
  const media = { width: 1920, height: 1080 };
  const first = setup(media);
  const view = zoomAround(IDENTITY_VIEW, { x: 300, y: 200 }, 3, first.box, first.bounds);
  const focus = viewFocus(view, first.box, first.picture);
  const second = setup(media, 'contain', { width: 640, height: 360 });
  const resized = viewAtFocus(view.scale, focus, second.box, second.picture, second.bounds);
  const again = viewFocus(resized, second.box, second.picture);
  close(again.x, focus.x);
  close(again.y, focus.y);
});

test('visible region and capture pixels', () => {
  const { box, picture, bounds } = setup({ width: 2000, height: 1000 });
  assert.deepEqual(visibleRegion(IDENTITY_VIEW, box, picture), { x: 0, y: 0, width: 1, height: 1 });
  const view = zoomAround(IDENTITY_VIEW, { x: 0, y: 0 }, 2, box, bounds);
  const region = visibleRegion(view, box, picture);
  close(region.width, 0.5);
  close(region.height, 0.5);
  assert.deepEqual(regionPixels(region, { width: 1280, height: 720 }), { x: 0, y: 0, width: 640, height: 360 });
  assert.deepEqual(regionPixels({ x: 0.999, y: 0.999, width: 0, height: 0 }, { width: 100, height: 100 }), {
    x: 99,
    y: 99,
    width: 1,
    height: 1,
  });
  assert.deepEqual(clampRegion({ x: 0.8, y: -0.2, width: -0.5, height: 0.4 }), {
    x: 0.30000000000000004,
    y: 0,
    width: 0.5,
    height: 0.2,
  });
});

const shape = (kind: Shape['kind'], points: { x: number; y: number }[], id = 1): Shape => ({
  id,
  kind,
  points,
  color: '#ff0000',
  width: 0.004,
});

test('shape outlines are path data in the pixels of the target size', () => {
  const size = { width: 1000, height: 500 };
  assert.equal(
    shapePath(
      shape('rectangle', [
        { x: 0.5, y: 0.5 },
        { x: 0.1, y: 0.2 },
      ]),
      size,
    ),
    'M100 100H500V250H100Z',
  );
  assert.match(
    shapePath(
      shape('ellipse', [
        { x: 0.1, y: 0.1 },
        { x: 0.3, y: 0.5 },
      ]),
      size,
    ),
    /^M100 150A100 100 0 1 0 300 150/,
  );
  assert.match(
    shapePath(
      shape('arrow', [
        { x: 0, y: 0 },
        { x: 0.5, y: 0 },
      ]),
      size,
    ),
    /^M0 0L500 0M/,
  );
  assert.match(
    shapePath(
      shape('pen', [
        { x: 0, y: 0 },
        { x: 0.1, y: 0.1 },
        { x: 0.2, y: 0 },
      ]),
      size,
    ),
    /^M0 0Q100 50 150 25L200 0$/,
  );
  assert.equal(shapePath(shape('pen', []), size), '');
  // Same shape, another size: the outline scales with the picture (captures at the source resolution).
  assert.equal(
    shapePath(
      shape('rectangle', [
        { x: 0.1, y: 0.2 },
        { x: 0.5, y: 0.5 },
      ]),
      { width: 2000, height: 1000 },
    ),
    'M200 200H1000V500H200Z',
  );
});

test('shift constraints hold in pixels on any aspect ratio', () => {
  const size = { width: 1600, height: 900 };
  const square = constrainEnd('rectangle', { x: 0.1, y: 0.1 }, { x: 0.3, y: 0.15 }, size);
  close((square.x - 0.1) * size.width, (square.y - 0.1) * size.height);
  const arrow = constrainEnd('arrow', { x: 0.5, y: 0.5 }, { x: 0.8, y: 0.52 }, size);
  close(arrow.y, 0.5);
  assert.deepEqual(constrainEnd('pen', { x: 0, y: 0 }, { x: 0.3, y: 0.1 }, size), { x: 0.3, y: 0.1 });
});

test('the eraser touches strokes, not the inside of outlines', () => {
  const size = { width: 1000, height: 1000 };
  const box = shape('rectangle', [
    { x: 0.2, y: 0.2 },
    { x: 0.6, y: 0.6 },
  ]);
  assert.ok(hitShape(box, { x: 0.2, y: 0.4 }, size));
  assert.ok(!hitShape(box, { x: 0.4, y: 0.4 }, size));
  const ring = shape('ellipse', [
    { x: 0.2, y: 0.2 },
    { x: 0.6, y: 0.6 },
  ]);
  assert.ok(hitShape(ring, { x: 0.6, y: 0.4 }, size));
  assert.ok(!hitShape(ring, { x: 0.4, y: 0.4 }, size));
  const line = shape('pen', [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.1 },
  ]);
  assert.ok(hitShape(line, { x: 0.5, y: 0.104 }, size));
  assert.ok(!hitShape(line, { x: 0.5, y: 0.2 }, size));
  assert.ok(
    !isMeaningful(
      shape('arrow', [
        { x: 0.1, y: 0.1 },
        { x: 0.101, y: 0.1 },
      ]),
      size,
    ),
  );
  assert.ok(isMeaningful(shape('pen', [{ x: 0.1, y: 0.1 }]), size));
});

test('annotation history: add, erase, clear, undo and redo', () => {
  const history = createAnnotationHistory();
  assert.ok(!history.canUndo() && !history.canRedo());
  history.add(shape('pen', [{ x: 0, y: 0 }], 1));
  history.add(
    shape(
      'arrow',
      [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      2,
    ),
  );
  assert.equal(history.shapes().length, 2);
  assert.ok(history.remove(new Set([1])));
  assert.ok(!history.remove(new Set([42])), 'erasing nothing is not a step');
  assert.deepEqual(
    history.shapes().map(item => item.id),
    [2],
  );
  assert.ok(history.clear());
  assert.ok(!history.clear());
  assert.equal(history.shapes().length, 0);
  assert.ok(history.undo());
  assert.ok(history.undo());
  assert.equal(history.shapes().length, 2);
  assert.ok(history.redo());
  assert.equal(history.shapes().length, 1);
  history.add(
    shape(
      'ellipse',
      [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      3,
    ),
  );
  assert.ok(!history.canRedo(), 'a new step drops the redo branch');
});
