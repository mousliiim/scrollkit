import assert from 'node:assert/strict';
import { phoneStatus } from '@scrollkit/protocol';
import { beforeEach, test } from 'vitest';
import { useRemote } from '../src/store';

const initial = useRemote.getState();
beforeEach(() => useRemote.setState(initial, true));

const history = [{ key: '1:0', author: 'a', name: 'A', text: 't', poster: '', at: 5, current: true, like: false }];
const status = (extra: Record<string, unknown>, state: Record<string, unknown> = {}) =>
  phoneStatus({ paired: true, active: true, state: { ready: true, playable: true, ...state }, ...extra });

test('lists the relay leaves out are carried over from the previous state', () => {
  const store = useRemote.getState();
  store.apply(status({ revisions: { lists: 'l1', comments: 'c1' } }, { history }), 1);
  assert.equal(useRemote.getState().state?.history.length, 1);
  assert.deepEqual(useRemote.getState().held, { lists: 'l1' }, 'no replies held yet');

  store.apply(
    status({ revisions: { lists: 'l1', comments: 'c1' }, kept: { lists: true, comments: false } }, { paused: true }),
    2,
  );
  const next = useRemote.getState();
  assert.equal(next.state?.history.length, 1, 'kept lists stay');
  assert.equal(next.state?.paused, true, 'the rest is fresh');
  assert.equal(next.receivedAt, 2);
});

test('a failure keeps the last state, counts failures and remembers when they started', () => {
  const store = useRemote.getState();
  store.apply(status({}, { history }), 1);
  store.disconnect(1000);
  store.disconnect(2500);
  const failed = useRemote.getState();
  assert.equal(failed.failures, 2);
  assert.equal(failed.failingSince, 1000);
  assert.equal(failed.playable, false);
  assert.equal(failed.state?.history.length, 1, 'the last state stays on screen');
  store.apply(status({}), 3);
  assert.equal(useRemote.getState().failingSince, undefined);
  assert.equal(useRemote.getState().failures, 0);
});

test('an unpaired answer after a pairing marks the session as ended', () => {
  const store = useRemote.getState();
  store.apply(status({}), 1);
  store.apply(phoneStatus({ paired: false }), 2);
  const ended = useRemote.getState();
  assert.equal(ended.paired, false);
  assert.equal(ended.everPaired, true);
});
