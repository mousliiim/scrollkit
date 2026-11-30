import assert from 'node:assert/strict';
import { onTestFinished, test, vi } from 'vitest';

/**
 * `wxt/browser` captures the extension API object when it is first imported (and node_modules are not
 * reset between tests), so every test installs its behaviour on this shared runtime.
 */
const runtime: { id: string; sendMessage: (message: { type: string }) => Promise<unknown> } = {
  id: 'test',
  sendMessage: async () => ({}),
};

test('keeps polling and reports a remote command error without disconnecting', async () => {
  const messages: string[] = [];
  const errors: unknown[][] = [];
  // `wxt/browser` resolves the extension API when it is imported, so the fake is installed first.
  runtime.sendMessage = async message => {
    messages.push(message.type);
    return message.type === 'poll' ? { commands: ['next'] } : {};
  };
  vi.stubGlobal('chrome', { runtime });
  vi.resetModules();
  const { createRemoteRelay } = await import('../src/content/remote-relay');
  const originalError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  onTestFinished(() => {
    console.error = originalError;
  });

  let tick: (() => void) | undefined;
  const owner = {
    setTimeout(callback: () => void) {
      tick = callback;
      return 1;
    },
    clearTimeout() {},
  };
  const relay = createRemoteRelay(
    { ownerDocument: { defaultView: owner } } as unknown as HTMLElement,
    () => ({}),
    () => {
      throw new Error('Command handler failed');
    },
    () => {},
  );
  relay.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof tick, 'function');
  assert.equal(errors.length, 1);
  const next = tick;
  tick = undefined;
  next?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.filter(type => type === 'poll').length, 2);
  assert.equal(typeof tick, 'function');
  relay.stop();
});

test('a stopped service worker does not end the remote session', async () => {
  let calls = 0;
  const delays: number[] = [];
  runtime.sendMessage = async () => {
    calls++;
    // The first poll is in flight when the worker stops: Chrome rejects the message.
    if (calls === 1) throw new Error('The message port closed before a response was received.');
    return { commands: [] };
  };
  vi.stubGlobal('chrome', { runtime });
  vi.resetModules();
  const { createRemoteRelay } = await import('../src/content/remote-relay');
  let tick: (() => void) | undefined;
  const owner = {
    setTimeout(callback: () => void, delay: number) {
      tick = callback;
      delays.push(delay);
      return 1;
    },
    clearTimeout() {},
  };
  const routes: boolean[] = [];
  const relay = createRemoteRelay(
    { ownerDocument: { defaultView: owner } } as unknown as HTMLElement,
    () => ({}),
    () => {},
    connected => routes.push(connected),
  );
  relay.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof tick, 'function', 'a retry is scheduled after the rejection');
  assert.ok((delays[0] ?? Number.POSITIVE_INFINITY) <= 500, 'the retry is quick');
  assert.deepEqual(routes, [], 'a failed delivery does not change the screen routing');
  tick?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2, 'polling resumed once the worker answers');
  relay.stop();
});
