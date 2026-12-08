import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { createAccumulator, createLatest } from '../src/pacing';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test('a latest-value sender sends one request at a time and ends on the last value', async () => {
  const sent: number[] = [];
  let release: () => void = () => {};
  const latest = createLatest<number>(
    value =>
      new Promise<void>(resolve => {
        sent.push(value);
        release = resolve;
      }),
    50,
  );
  for (let value = 1; value <= 20; value++) latest.push(value);
  await vi.advanceTimersByTimeAsync(0);
  assert.deepEqual(sent, [20]);
  latest.push(21);
  latest.push(22);
  await vi.advanceTimersByTimeAsync(200);
  assert.deepEqual(sent, [20], 'nothing more while a request is in flight');
  release();
  await vi.advanceTimersByTimeAsync(200);
  assert.deepEqual(sent, [20, 22]);
});

test('an accumulator adds movements, caps each request and loses nothing', async () => {
  const sent: number[] = [];
  const accumulator = createAccumulator(
    async value => {
      sent.push(value);
    },
    { spacing: 50, limit: 3 },
  );
  for (let index = 0; index < 10; index++) accumulator.add(0.5);
  accumulator.add(Number.NaN);
  await vi.advanceTimersByTimeAsync(1000);
  assert.deepEqual(sent, [3, 2]);
});
