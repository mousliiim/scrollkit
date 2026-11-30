/**
 * Classification of network addresses for upstream fetches. The relay only ever connects to public unicast
 * addresses: loopback, private, link-local, CGNAT, multicast, documentation, benchmarking and other reserved ranges
 * are refused, in IPv4 and IPv6, including IPv4-mapped (`::ffff:10.0.0.1`), IPv4-compatible and NAT64 forms.
 */
import { isIPv4, isIPv6 } from 'node:net';

type Range = readonly [prefix: number, bits: number];

/** IPv4 ranges that are never public (RFC 6890 and friends). */
const BLOCKED_V4: readonly Range[] = [
  [0x00000000, 8], // 0.0.0.0/8 "this network"
  [0x0a000000, 8], // 10/8 private
  [0x64400000, 10], // 100.64/10 CGNAT
  [0x7f000000, 8], // 127/8 loopback
  [0xa9fe0000, 16], // 169.254/16 link-local
  [0xac100000, 12], // 172.16/12 private
  [0xc0000000, 24], // 192.0.0/24 IETF protocol assignments
  [0xc0000200, 24], // 192.0.2/24 TEST-NET-1
  [0xc0586300, 24], // 192.88.99/24 6to4 relay anycast
  [0xc0a80000, 16], // 192.168/16 private
  [0xc6120000, 15], // 198.18/15 benchmarking
  [0xc6336400, 24], // 198.51.100/24 TEST-NET-2
  [0xcb007100, 24], // 203.0.113/24 TEST-NET-3
  [0xe0000000, 4], // 224/4 multicast
  [0xf0000000, 4], // 240/4 reserved + broadcast
];

function v4Number(address: string): number {
  return address.split('.').reduce((value, part) => value * 256 + Number(part), 0);
}

export function isPublicIPv4(address: string): boolean {
  if (!isIPv4(address)) return false;
  const value = v4Number(address);
  return !BLOCKED_V4.some(([prefix, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) >>> 0 === prefix;
  });
}

/** Expands an IPv6 address into 8 16-bit groups (handles `::` and a trailing dotted IPv4). */
function v6Groups(address: string): number[] | null {
  if (!isIPv6(address)) return null;
  let text = address.split('%')[0] ?? '';
  const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted?.[1]) {
    const value = v4Number(dotted[1]);
    text = `${text.slice(0, -dotted[1].length)}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const parse = (part: string) => (part ? part.split(':').map(group => Number.parseInt(group, 16)) : []);
  const start = parse(head);
  const end = tail === undefined ? [] : parse(tail);
  const missing = 8 - start.length - end.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return null;
  return [...start, ...Array<number>(missing).fill(0), ...end];
}

const embeddedV4 = (high: number, low: number) => [(high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255].join('.');

export function isPublicIPv6(address: string): boolean {
  const groups = v6Groups(address);
  if (!groups) return false;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const zeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // ::, ::1, IPv4-compatible (::a.b.c.d) and IPv4-mapped (::ffff:a.b.c.d): judge the embedded IPv4.
  if (zeroPrefix && (g5 === 0 || g5 === 0xffff)) {
    if (g5 === 0 && g6 === 0 && g7 <= 1) return false;
    return isPublicIPv4(embeddedV4(g6, g7));
  }
  // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48.
  if (g0 === 0x64 && g1 === 0xff9b) return g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && isPublicIPv4(embeddedV4(g6, g7));
  // 6to4 (2002::/16) embeds an IPv4 in groups 1–2.
  if (g0 === 0x2002) return isPublicIPv4(embeddedV4(g1, g2));
  // Teredo 2001::/32, documentation 2001:db8::/32, ORCHIDv2 2001:20::/28, benchmarking 2001:2::/48.
  if (g0 === 0x2001 && (g1 === 0 || g1 === 0xdb8 || (g1 & 0xfff0) === 0x20 || (g1 === 2 && g2 === 0))) return false;
  // Only global unicast 2000::/3 is public; this excludes ULA fc00::/7, link-local fe80::/10, multicast ff00::/8.
  return (g0 & 0xe000) === 0x2000;
}

/** True only for a public unicast address (IPv4 or IPv6). */
export function isPublicAddress(address: string | undefined): boolean {
  if (!address) return false;
  return isIPv4(address) ? isPublicIPv4(address) : isPublicIPv6(address);
}
