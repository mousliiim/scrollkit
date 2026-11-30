/**
 * HTTP byte ranges (RFC 9110 §14) for media delivery.
 *
 * Policy: one range per request. A `Range` header with several ranges, or one that is syntactically invalid, is
 * ignored and the whole representation is sent with 200, as the RFC allows; media elements only ever ask for a
 * single range. A valid range that does not overlap the media is answered with 416 and `Content-Range: bytes * /size`.
 */

export type RangeRequest =
  | { kind: 'full' }
  | { kind: 'partial'; start: number; end: number }
  | { kind: 'unsatisfiable' }
  /** The size is unknown yet: `start` is known, `end` (inclusive) or `suffix` will be resolved later. */
  | { kind: 'open'; start: number; end?: number; suffix?: number };

const SINGLE = /^bytes=(\d{0,15})-(\d{0,15})$/;

/** Parses a Range header against a known size (or `undefined` when the size is not known yet). */
export function parseRange(header: string | undefined, size: number | undefined): RangeRequest {
  if (!header) return { kind: 'full' };
  const match = header.trim().match(SINGLE);
  if (!match) return { kind: 'full' };
  const [, first = '', last = ''] = match;
  if (!first && !last) return { kind: 'full' };
  if (!first) {
    const suffix = Number(last);
    if (suffix === 0) return { kind: 'unsatisfiable' };
    if (size === undefined) return { kind: 'open', start: 0, suffix };
    return size === 0 ? { kind: 'unsatisfiable' } : { kind: 'partial', start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last ? Number(last) : undefined;
  if (end !== undefined && end < start) return { kind: 'full' };
  if (size === undefined) return { kind: 'open', start, ...(end !== undefined && { end }) };
  if (start >= size) return { kind: 'unsatisfiable' };
  return { kind: 'partial', start, end: Math.min(end ?? size - 1, size - 1) };
}

/** Resolves an `open` range once the size is known. */
export function resolveRange(range: RangeRequest, size: number): RangeRequest {
  if (range.kind !== 'open') return range;
  if (range.suffix !== undefined) {
    return size === 0 ? { kind: 'unsatisfiable' } : { kind: 'partial', start: Math.max(0, size - range.suffix), end: size - 1 };
  }
  if (range.start >= size) return { kind: 'unsatisfiable' };
  return { kind: 'partial', start: range.start, end: Math.min(range.end ?? size - 1, size - 1) };
}

/**
 * `If-Range`: the range applies only when the validator still matches (strong ETag comparison, or the exact
 * Last-Modified date); otherwise the whole representation is sent.
 */
export function ifRangeMatches(header: string | undefined, etag: string | undefined, lastModified: string | undefined): boolean {
  if (!header) return true;
  const value = header.trim();
  if (value.startsWith('"') || value.startsWith('W/')) return Boolean(etag) && !value.startsWith('W/') && value === etag;
  return Boolean(lastModified) && value === lastModified;
}

/** Parses an upstream `Content-Range: bytes a-b/size` (or `bytes * /size`), rejecting inconsistent values. */
export function parseContentRange(header: string | null): { start: number; end: number; size: number | undefined } | null {
  const match = header?.match(/^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15}|\*)$/);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const size = match[3] === '*' ? undefined : Number(match[3]);
  if (end < start || (size !== undefined && end >= size)) return null;
  return { start, end, size };
}

export function unsatisfiedSize(header: string | null): number | undefined {
  const match = header?.match(/^bytes \*\/(\d{1,15})$/);
  return match ? Number(match[1]) : undefined;
}
