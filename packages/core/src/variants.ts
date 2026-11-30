import type { VideoVariant } from '@scrollkit/protocol';

/** `auto` adapts to playback health, `best` is the highest bitrate, otherwise a label such as `720p`. */
export type QualityPreference = 'auto' | 'best' | (string & {});

/** Heights the adaptive quality ceiling can step through. */
export const QUALITY_STEPS = [270, 360, 480, 540, 720, 1080, 1440, 2160] as const;

const height = (variant: VideoVariant) => Number.parseInt(variant.label, 10);

/**
 * Picks the variant for a quality preference. Variants are sorted from the highest bitrate.
 * `auto` uses the highest variant at or below `cap`; unknown labels fall back to the same rule.
 */
export function pickVariant(clip: { variants: readonly VideoVariant[] }, quality: QualityPreference, cap = 720): VideoVariant {
  const { variants } = clip;
  const [best] = variants;
  if (!best) throw new Error('A clip needs at least one variant.');
  if (quality === 'best') return best;
  if (quality !== 'auto') {
    const exact = variants.find(value => value.label === quality);
    if (exact) return exact;
  }
  const ceiling = quality === 'auto' ? cap : Number.parseInt(quality, 10);
  return variants.find(value => !(height(value) > ceiling)) ?? variants.at(-1) ?? best;
}
