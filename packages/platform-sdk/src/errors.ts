import type { PlatformId } from './content';

/** Failures an adapter reports; interfaces map each code to a localized message. */
export const PLATFORM_ERROR_CODES = [
  'unsupported',
  'unauthenticated',
  'rate-limited',
  'not-found',
  'restricted',
  'network',
  'invalid-response',
] as const;

export type PlatformErrorCode = (typeof PLATFORM_ERROR_CODES)[number];

export class PlatformError extends Error {
  readonly platform: PlatformId;
  readonly code: PlatformErrorCode;

  constructor(platform: PlatformId, code: PlatformErrorCode, message = `${platform}: ${code}`) {
    super(message);
    this.name = 'PlatformError';
    this.platform = platform;
    this.code = code;
  }
}

export const isPlatformError = (value: unknown): value is PlatformError => value instanceof PlatformError;
