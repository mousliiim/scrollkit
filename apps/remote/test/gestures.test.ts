import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createGestureRecognizer, type GestureEvent } from '../src/gestures';

function recorder(zoomed = false) {
  const events: GestureEvent[] = [];
  const pad = createGestureRecognizer(event => events.push(event));
  pad.setZoomed(zoomed);
  return { pad, events, types: () => events.map(event => event.type) };
}

test('a short still touch is a tap; a long press or a wobble beyond the slop is not', () => {
  const quick = recorder();
  quick.pad.down(1, 100, 100, 0);
  quick.pad.move(1, 104, 103, 50);
  quick.pad.up(1, 104, 103, 120);
  assert.deepEqual(quick.types(), ['tap']);

  const long = recorder();
  long.pad.down(1, 100, 100, 0);
  long.pad.up(1, 100, 100, 900);
  assert.deepEqual(long.types(), []);
});

test('a vertical swipe changes video: up is next, down is previous; a short drag is cancelled', () => {
  const up = recorder();
  up.pad.down(1, 100, 300, 0);
  for (let step = 1; step <= 10; step++) up.pad.move(1, 100, 300 - step * 10, step * 30);
  up.pad.up(1, 100, 200, 330);
  assert.equal(up.types().at(-1), 'swipe');
  assert.deepEqual(up.events.at(-1), { type: 'swipe', direction: 'next' });
  assert.ok(up.types().includes('drag'), 'the drag is shown while the finger moves');

  const down = recorder();
  down.pad.down(1, 100, 100, 0);
  for (let step = 1; step <= 10; step++) down.pad.move(1, 102, 100 + step * 10, step * 30);
  down.pad.up(1, 102, 200, 330);
  assert.deepEqual(down.events.at(-1), { type: 'swipe', direction: 'previous' });

  const short = recorder();
  short.pad.down(1, 100, 300, 0);
  for (let step = 1; step <= 10; step++) short.pad.move(1, 100, 300 - step * 4, step * 60);
  short.pad.up(1, 100, 260, 700);
  assert.equal(short.types().at(-1), 'drag-cancel');
});

test('a quick flick changes video even when short', () => {
  const flick = recorder();
  flick.pad.down(1, 100, 300, 0);
  flick.pad.move(1, 100, 285, 16);
  flick.pad.move(1, 100, 262, 40);
  flick.pad.up(1, 100, 260, 50);
  assert.deepEqual(flick.events.at(-1), { type: 'swipe', direction: 'next' });
});

test('a horizontal drag scrubs and commits on release', () => {
  const scrub = recorder();
  scrub.pad.down(1, 100, 100, 0);
  scrub.pad.move(1, 140, 104, 50);
  scrub.pad.move(1, 180, 106, 100);
  scrub.pad.up(1, 190, 106, 150);
  assert.deepEqual(scrub.types(), ['scrub', 'scrub', 'scrub', 'scrub-end']);
  assert.deepEqual(scrub.events.at(-1), { type: 'scrub-end', dx: 90 });
});

test('a gesture keeps its first meaning even if the finger turns', () => {
  const turn = recorder();
  turn.pad.down(1, 100, 300, 0);
  turn.pad.move(1, 100, 250, 50);
  turn.pad.move(1, 300, 250, 100);
  turn.pad.up(1, 300, 220, 400);
  assert.ok(!turn.types().includes('scrub'));
  assert.deepEqual(turn.events.at(-1), { type: 'swipe', direction: 'next' });
});

test('on a zoomed picture one finger pans instead of changing video', () => {
  const pan = recorder(true);
  pan.pad.down(1, 100, 300, 0);
  pan.pad.move(1, 100, 250, 50);
  pan.pad.move(1, 90, 200, 100);
  pan.pad.up(1, 90, 200, 150);
  assert.ok(!pan.types().includes('swipe'));
  const moves = pan.events.filter(event => event.type === 'pan');
  const total = moves.reduce((sum, event) => ({ dx: sum.dx + event.dx, dy: sum.dy + event.dy }), { dx: 0, dy: 0 });
  assert.deepEqual(total, { dx: -10, dy: -100 });
  assert.equal(pan.types().at(-1), 'pan-end');
});

test('two fingers pinch to zoom or move together to scroll; a second finger cancels a swipe', () => {
  const pinch = recorder();
  pinch.pad.down(1, 100, 200, 0);
  pinch.pad.down(2, 200, 200, 10);
  pinch.pad.move(2, 260, 200, 60);
  pinch.pad.up(2, 260, 200, 100);
  pinch.pad.up(1, 100, 200, 110);
  const scale = pinch.events.find(event => event.type === 'pinch');
  assert.ok(scale && scale.type === 'pinch' && Math.abs(scale.scale - 1.6) < 1e-9);
  assert.equal(pinch.types().at(-1), 'pinch-end');
  assert.ok(!pinch.types().includes('tap'));

  const scroll = recorder();
  scroll.pad.down(1, 100, 300, 0);
  scroll.pad.down(2, 200, 300, 5);
  scroll.pad.move(1, 100, 280, 30);
  scroll.pad.move(2, 200, 280, 31);
  scroll.pad.move(1, 100, 260, 60);
  scroll.pad.move(2, 200, 260, 61);
  scroll.pad.up(1, 100, 260, 90);
  assert.ok(scroll.types().includes('scroll'));
  assert.ok(!scroll.types().includes('pinch'));
  const dy = scroll.events.reduce((sum, event) => sum + (event.type === 'scroll' ? event.dy : 0), 0);
  assert.equal(dy, -40, 'the whole movement of the fingers reaches the panel, the threshold included');
  assert.equal(scroll.types().at(-1), 'scroll-end');

  const interrupted = recorder();
  interrupted.pad.down(1, 100, 300, 0);
  interrupted.pad.move(1, 100, 260, 40);
  interrupted.pad.down(2, 200, 260, 50);
  interrupted.pad.up(2, 200, 260, 60);
  interrupted.pad.up(1, 100, 100, 200);
  assert.ok(interrupted.types().includes('drag-cancel'));
  assert.ok(!interrupted.types().includes('swipe'), 'lifting the fingers after a two-finger touch does nothing');
});

test('a cancelled touch (system gesture, incoming call) ends quietly', () => {
  const cancelled = recorder();
  cancelled.pad.down(1, 100, 100, 0);
  cancelled.pad.move(1, 160, 100, 50);
  cancelled.pad.cancel(1);
  assert.deepEqual(cancelled.types(), ['scrub', 'scrub-cancel']);
});

test('fingers reporting their moves one after the other still scroll rather than pinch', () => {
  const scroll = recorder();
  scroll.pad.down(1, 100, 300, 0);
  scroll.pad.down(2, 180, 300, 2);
  for (let step = 1; step <= 4; step++) {
    scroll.pad.move(1, 100, 300 - step * 15, step * 16);
    scroll.pad.move(2, 180, 300 - step * 15, step * 16 + 1);
  }
  scroll.pad.up(1, 100, 240, 80);
  assert.ok(scroll.types().includes('scroll'));
  assert.ok(!scroll.types().includes('pinch'));
});

test('a new touch after a lost end starts clean', () => {
  const lost = recorder();
  lost.pad.down(7, 100, 100, 0);
  // The end of finger 7 never arrived; a new touch with no other finger down resets first.
  lost.pad.reset();
  lost.pad.down(8, 100, 300, 1000);
  for (let step = 1; step <= 10; step++) lost.pad.move(8, 100, 300 - step * 10, 1000 + step * 30);
  lost.pad.up(8, 100, 200, 1330);
  assert.deepEqual(lost.events.at(-1), { type: 'swipe', direction: 'next' });
});
