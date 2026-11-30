/**
 * Typed partial test double. A test provides only the members the code under test uses;
 * calling anything else fails loudly, which is what a test wants.
 */
export function fake<T>(members: Partial<T> = {}): T {
  return members as T;
}

/** Runs pending microtasks and one macrotask turn. */
export const settle = () => new Promise<void>(resolve => setImmediate(resolve));
