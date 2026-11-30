import assert from 'node:assert/strict';
import { test } from 'vitest';
import { type ClockPlan, screenClock } from '../src/screen-clock';

/** The decision without the measured drift (checked separately). */
const decision = ({ drift: _drift, ...plan }: ClockPlan) => plan;

test('corrects moderate playback drift without seeking', () => {
  const frame = { media: { time: 10, duration: 30 }, paused: false, rate: 1, age: 100 };
  assert.deepEqual(decision(screenClock(frame, 100, 9.8, 30)), { running: true, rate: 1.03 });
  assert.deepEqual(decision(screenClock(frame, 100, 10.6, 30)), { running: true, rate: 0.97 });
  assert.deepEqual(decision(screenClock(frame, 100, 10.2, 30)), { running: true, rate: 1 });
});

test('seeks explicitly, keeps paused frames fixed and stays smooth across a loop boundary', () => {
  const paused = { media: { time: 9, duration: 10 }, paused: true, rate: 1, age: 2500 };
  assert.deepEqual(decision(screenClock(paused, 100, 7, 10)), { running: false, seek: 9, rate: 1 });
  assert.deepEqual(decision(screenClock({ ...paused, paused: false, age: 500 }, 0, 9.25, 10, true)), {
    running: true,
    seek: 9.5,
    rate: 1,
  });
  const looping = screenClock({ ...paused, paused: false, age: 1100 }, 0, 9.85, 10);
  assert.equal(looping.seek, undefined);
  assert.equal(looping.rate, 1.02);
});

test('reports the signed drift and, without rate control, only seeks beyond a wider tolerance', () => {
  const frame = { media: { time: 10, duration: 30 }, paused: false, rate: 1, age: 0 };
  assert.ok(Math.abs(screenClock(frame, 0, 9.5, 30).drift - 0.5) < 1e-9);
  // 1.5 s behind: a screen that can nudge its rate seeks (beyond 1.25 s); one that cannot waits until 2 s.
  assert.equal(screenClock(frame, 0, 8.5, 30).seek, 10);
  const fixedRate = screenClock(frame, 0, 8.5, 30, false, { noRateControl: true });
  assert.equal(fixedRate.seek, undefined);
  assert.equal(fixedRate.rate, 1);
  assert.equal(screenClock(frame, 0, 7.9, 30, false, { noRateControl: true }).seek, 10);
});
