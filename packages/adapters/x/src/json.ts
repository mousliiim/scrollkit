/**
 * Narrowing helpers for X's GraphQL payloads. Every payload is untrusted `unknown` data whose shape
 * changes without notice, so fields are read defensively and validated where they are used.
 */
import { record, type UnknownRecord } from '@scrollkit/protocol';

export type { UnknownRecord };
export { record };

/** Reads a nested property path, returning undefined as soon as a step is not an object. */
export function at(value: unknown, ...path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    const parent = record(current);
    if (!parent) return undefined;
    current = parent[key];
  }
  return current;
}

export const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
export const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Depth-first walk over every object and array inside a payload (each visited once). */
export function* objects(root: unknown): Generator<UnknownRecord> {
  const stack: unknown[] = [root];
  const seen = new WeakSet<object>();
  while (stack.length) {
    const value = stack.pop();
    const node = record(value);
    if (!node || seen.has(node)) continue;
    seen.add(node);
    yield node;
    const children = Object.values(node);
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
}
