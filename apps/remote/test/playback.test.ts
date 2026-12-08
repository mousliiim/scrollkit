import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  connectionPhase,
  estimatePosition,
  formatPostDate,
  formatTime,
  OFFLINE_AFTER_MS,
  pollDelay,
  scrubSpan,
} from '../src/playback';

const sample = { time: 10, duration: 60, paused: false, stalled: false, rate: 1, age: 200, receivedAt: 1000 };

test('the position advances with the report age and the time since it arrived, at the playback rate', () => {
  assert.equal(estimatePosition(sample, 1000), 10.2);
  assert.equal(estimatePosition(sample, 1800), 11);
  assert.equal(estimatePosition({ ...sample, rate: 2 }, 1800), 12);
  assert.equal(estimatePosition({ ...sample, paused: true }, 5000), 10);
  assert.equal(estimatePosition({ ...sample, stalled: true }, 5000), 10);
  assert.equal(estimatePosition({ ...sample, time: 59.5 }, 2000), (59.5 + 1.2) % 60, 'short videos loop');
  assert.equal(estimatePosition({ ...sample, paused: true, time: 80 }, 0), 60);
});

test('times read as m:ss or h:mm:ss', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(9.9), '0:09');
  assert.equal(formatTime(75), '1:15');
  assert.equal(formatTime(3725), '1:02:05');
  assert.equal(formatTime(Number.NaN), '0:00');
  assert.equal(scrubSpan(6), 10);
  assert.equal(scrubSpan(64), 64);
  assert.equal(scrubSpan(3600), 120);
});

test('the connection phase tells waiting, unpaired, closed, ready, reconnecting and offline apart', () => {
  const base = { answered: true, failingSince: undefined, paired: true, active: true, now: 10_000 };
  assert.equal(connectionPhase({ ...base, answered: false }), 'connecting');
  assert.equal(connectionPhase({ ...base, paired: false }), 'unpaired');
  assert.equal(connectionPhase({ ...base, active: false }), 'idle');
  assert.equal(connectionPhase(base), 'ready');
  assert.equal(connectionPhase({ ...base, failingSince: 9000 }), 'reconnecting');
  assert.equal(connectionPhase({ ...base, failingSince: 10_000 - OFFLINE_AFTER_MS }), 'offline');
  assert.equal(connectionPhase({ ...base, answered: false, failingSince: 0 }), 'offline');
});

test('polling backs off while the relay does not answer', () => {
  assert.equal(pollDelay('ready', 0), 1200);
  assert.equal(pollDelay('reconnecting', 1), 1200);
  assert.equal(pollDelay('reconnecting', 2), 2400);
  assert.equal(pollDelay('offline', 3), 4800);
  assert.equal(pollDelay('offline', 12), 5000);
});

test('X dates read as a time today, a day this year, a full date otherwise', () => {
  const now = new Date('2026-11-27T18:00:00Z');
  assert.match(formatPostDate('Wed Nov 27 10:24:00 +0000 2026', 'en', now), /^\d{2}:\d{2}/);
  assert.equal(formatPostDate('Mon Nov 03 10:24:00 +0000 2026', 'en', now), 'Nov 3');
  assert.equal(formatPostDate('Mon Nov 03 10:24:00 +0000 2025', 'fr', now), '3 nov. 2025');
  assert.equal(formatPostDate('il y a 2 h', 'fr', now), 'il y a 2 h');
  assert.equal(formatPostDate('', 'fr', now), '');
});
