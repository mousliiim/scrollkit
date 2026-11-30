import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { test } from 'vitest';
import { qrMatrix, qrSvg } from '../src/qr';

/** Renders the matrix (4 px per module, white quiet zone) and decodes it with an independent decoder. */
function decode(text: string): string | undefined {
  const { size, path } = qrMatrix(text);
  const scale = 4;
  const side = (size + 8) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)/g)) {
    for (let dy = 0; dy < scale; dy++) {
      for (let dx = 0; dx < scale; dx++) {
        const index = (((Number(y) + 4) * scale + dy) * side + (Number(x) + 4) * scale + dx) * 4;
        pixels[index] = 0;
        pixels[index + 1] = 0;
        pixels[index + 2] = 0;
      }
    }
  }
  return jsQR(pixels, side, side)?.data;
}

test('QR codes of local addresses decode back to the same text', () => {
  for (const text of ['http://192.168.1.20:4781/', 'http://192.168.1.20:4781/#screen=482731', 'https://10.0.0.7:4782/']) {
    assert.equal(decode(text), text);
  }
  assert.match(qrSvg('http://192.168.1.20:4781/', 'Scan <me>'), /aria-label="Scan &#60;me&#62;"/);
});
