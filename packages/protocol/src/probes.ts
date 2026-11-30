/**
 * Media types a receiver probes (canPlayType, MediaSource.isTypeSupported, MediaCapabilities). A fixed, small list:
 * profiles stay bounded and comparable, and receivers never send arbitrary strings (less fingerprinting surface).
 *
 * Written in ES5 style (`var`, no arrow functions): the universal screen runtime imports it and is compiled to ES5.
 */
export var MEDIA_PROBES = {
  'mp4/avc': 'video/mp4; codecs="avc1.640028, mp4a.40.2"',
  'mp4/avc-baseline': 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"',
  'mp4/hevc': 'video/mp4; codecs="hvc1.1.6.L93.B0, mp4a.40.2"',
  'mp4/av1': 'video/mp4; codecs="av01.0.05M.08"',
  'mp4/vp9': 'video/mp4; codecs="vp09.00.10.08"',
  'webm/vp8': 'video/webm; codecs="vp8, vorbis"',
  'webm/vp9': 'video/webm; codecs="vp9, opus"',
  mp4: 'video/mp4',
  webm: 'video/webm',
  hls: 'application/vnd.apple.mpegurl',
};

export type MediaProbe = keyof typeof MEDIA_PROBES;

export var MEDIA_PROBE_KEYS = [
  'mp4/avc',
  'mp4/avc-baseline',
  'mp4/hevc',
  'mp4/av1',
  'mp4/vp9',
  'webm/vp8',
  'webm/vp9',
  'mp4',
  'webm',
  'hls',
] as MediaProbe[];

/** `supported`/`unsupported`/`unknown` come from the APIs; `confirmed`/`failed` from real playback on the receiver. */
export var CAPABILITY_STATES = ['supported', 'unsupported', 'unknown', 'confirmed', 'failed'] as const;
export type CapabilityState = (typeof CAPABILITY_STATES)[number];

/** Version of the screen protocol spoken by this build (relay and receivers ship together). */
export var ENGINE_PROTOCOL = 2;
