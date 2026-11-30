/**
 * Top-level MP4 box scan, used by the prefetcher. A player needs the `moov` box (the index of the samples) before it
 * can show a frame. Web-optimized files put it at the start, but many files keep it after `mdat`, at the end: then
 * prefetching the first bytes is not enough and the tail of the file must be fetched too.
 */

export interface Mp4Layout {
  /** `moov` lies entirely inside the scanned bytes. */
  moovInHead: boolean;
  /** Offset where the boxes after `mdat` start (where `moov` probably is), when it lies outside the scanned bytes. */
  tailStart?: number;
  /** The bytes do not look like an MP4 (other containers: nothing to plan). */
  unknown: boolean;
}

const TYPE = /^[\w ©]{4}$/;

/** Scans top-level boxes of `head` (the first bytes of a file of `size` bytes). */
export function scanMp4(head: Uint8Array, size: number): Mp4Layout {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let offset = 0;
  let first = true;
  while (offset + 8 <= head.byteLength) {
    let length = view.getUint32(offset);
    const type = String.fromCharCode(...head.subarray(offset + 4, offset + 8));
    if (!TYPE.test(type) || (first && type !== 'ftyp' && type !== 'styp' && type !== 'moov' && type !== 'free')) {
      return { moovInHead: false, unknown: true };
    }
    first = false;
    let header = 8;
    if (length === 1) {
      if (offset + 16 > head.byteLength) break;
      const high = view.getUint32(offset + 8);
      const low = view.getUint32(offset + 12);
      length = high * 2 ** 32 + low;
      header = 16;
    } else if (length === 0) {
      length = size - offset;
    }
    if (length < header) return { moovInHead: false, unknown: true };
    if (type === 'moov') {
      return offset + length <= head.byteLength ? { moovInHead: true, unknown: false } : { moovInHead: false, unknown: false };
    }
    if (type === 'mdat') {
      const after = offset + length;
      return after < size ? { moovInHead: false, tailStart: after, unknown: false } : { moovInHead: false, unknown: false };
    }
    offset += length;
  }
  return { moovInHead: false, unknown: false };
}
