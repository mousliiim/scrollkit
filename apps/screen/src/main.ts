/**
 * Modern enhancements of the external screen (ES2017 module, loaded by browsers that support modules). Playback,
 * synchronization, transport and pairing all live in the universal runtime (`boot.ts`), which runs everywhere.
 * This module refines the capability profile with MediaCapabilities, which reports whether decoding is supported
 * (and smooth) for the formats canPlayType only answers "maybe" to.
 */
import { MEDIA_PROBES, type MediaProbe } from '@scrollkit/protocol/probes';
import { qrSvg } from '@scrollkit/ui/qr';
import type { CapabilityPatch } from './bridge';

/** A typical rendition for each probe: what the screen would really be asked to decode. */
const PROBE_SIZE = { width: 1080, height: 1920, bitrate: 5_000_000, framerate: 30 };
const BASELINE_PROBE_SIZE = { width: 640, height: 360, bitrate: 800_000, framerate: 30 };
const CODEC_PROBES: MediaProbe[] = ['mp4/avc', 'mp4/avc-baseline', 'mp4/hevc', 'mp4/av1', 'mp4/vp9', 'webm/vp8', 'webm/vp9'];

async function refineWithMediaCapabilities(current: Record<string, string>): Promise<CapabilityPatch['media']> {
  const capabilities = navigator.mediaCapabilities;
  if (!capabilities?.decodingInfo) return {};
  const media: Record<string, string> = {};
  await Promise.all(
    CODEC_PROBES.map(async probe => {
      if (current[probe] !== 'unknown') return;
      const type = MEDIA_PROBES[probe];
      const container = type.split(';')[0] ?? '';
      const codec = type.match(/codecs="([^",]+)/)?.[1]?.trim();
      if (!codec) return;
      try {
        const info = await capabilities.decodingInfo({
          type: 'file',
          video: {
            contentType: `${container}; codecs="${codec}"`,
            ...(probe === 'mp4/avc-baseline' ? BASELINE_PROBE_SIZE : PROBE_SIZE),
          },
        });
        // Only override the runtime's answer when the API is affirmative or definitively negative.
        media[probe] = info.supported ? 'supported' : 'unsupported';
      } catch {
        // Invalid configuration for this browser: keep the canPlayType answer.
      }
    }),
  );
  return media;
}

async function enhance(): Promise<void> {
  const runtime = window.scrollkitScreen;
  if (!runtime) return;
  const media = await refineWithMediaCapabilities(runtime.capabilities().media);
  runtime.refine({ runtime: 'modern', media });
}

/**
 * A QR code next to the pairing code: a phone scanning it opens the remote with the code filled in. It holds the
 * local address and the short-lived code only. Hidden when the page was opened on this computer (127.0.0.1), where
 * a phone could not reach the address.
 */
function pairingQr(): void {
  const code = document.getElementById('screen-code');
  const figure = document.getElementById('lobby-qr');
  const image = document.getElementById('lobby-qr-image');
  if (!code || !figure || !image) return;
  const local = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(location.hostname);
  let shown = '';
  const update = () => {
    const value = /^\d{6}$/.test(code.textContent ?? '') ? (code.textContent ?? '') : '';
    figure.hidden = !value || local;
    if (!value || local || value === shown) return;
    shown = value;
    image.innerHTML = qrSvg(`${location.origin}/#screen=${value}`, 'QR code');
  };
  new MutationObserver(update).observe(code, { childList: true, characterData: true, subtree: true });
  update();
}

pairingQr();
void enhance();
