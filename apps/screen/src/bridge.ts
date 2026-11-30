/**
 * Contract between the universal runtime (`boot.ts`, ES5, always loaded) and the ES module (`main.ts`, modern
 * browsers only). The runtime plays and synchronizes everywhere; the module only refines what modern APIs can tell
 * better (decoding support from MediaCapabilities) and marks the runtime as modern.
 */
import type { RuntimeCapabilities } from './runtime/capabilities';

export interface CapabilityPatch {
  runtime?: 'modern';
  autoplay?: 'allowed' | 'muted' | 'blocked' | 'unknown';
  media?: { [probe: string]: string };
}

export interface ScreenEnhancements {
  capabilities(): RuntimeCapabilities;
  refine(patch: CapabilityPatch): void;
}

declare global {
  interface Window {
    scrollkitScreen?: ScreenEnhancements;
  }
}
