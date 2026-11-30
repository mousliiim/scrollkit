/**
 * QR codes for the local addresses ScrollKit shows (the phone remote, a screen's pairing link). They only ever
 * contain a local URL and, for screens, the short-lived pairing code: never a token or a permanent credential.
 * Encoding is done by `qrcode-generator` (MIT, no dependencies); this module only turns it into an SVG path.
 */
import qrcode from 'qrcode-generator';

export interface QrMatrix {
  /** Modules per side, without the quiet zone. */
  size: number;
  /** SVG path of the dark modules, one unit per module. */
  path: string;
}

export function qrMatrix(text: string): QrMatrix {
  const code = qrcode(0, 'M');
  code.addData(text, 'Byte');
  code.make();
  const size = code.getModuleCount();
  let path = '';
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) if (code.isDark(row, column)) path += `M${column} ${row}h1v1h-1z`;
  }
  return { size, path };
}

/** A standalone SVG (dark modules on white, 4-module quiet zone) for vanilla pages. */
export function qrSvg(text: string, label: string): string {
  const { size, path } = qrMatrix(text);
  const escaped = label.replace(/[&<>"]/g, character => `&#${character.charCodeAt(0)};`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 ${size + 8} ${size + 8}" role="img" aria-label="${escaped}" shape-rendering="crispEdges"><rect x="-4" y="-4" width="${size + 8}" height="${size + 8}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
