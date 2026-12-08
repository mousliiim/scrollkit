/**
 * Official ScrollKit marks, embedded from `assets/brand/logo` as data URLs (the files are not redrawn).
 * Data URLs keep the gradients of each SVG isolated from the host page and from each other, and need no
 * web-accessible resource on x.com. The `-dark`/`-light` suffix names the background the logo sits on.
 */

import markBlue from '../../../assets/brand/logo/mark-blue.svg?inline';
import markOnLight from '../../../assets/brand/logo/mark-dark.svg?inline';
import horizontalOnDark from '../../../assets/brand/logo/scrollkit-horizontal-dark.svg?inline';
import horizontalOnLight from '../../../assets/brand/logo/scrollkit-horizontal-light.svg?inline';
import mark from '../../../assets/brand/logo/scrollkit-mark.svg?inline';

export const BRAND_NAME = 'ScrollKit';
export const BRAND_TAGLINE = 'Control the feed.';

export const brandMark: string = mark;
/** The mark for light backgrounds (dark cards). */
export const brandMarkOnLight: string = markOnLight;
/** The mark in X's blue, for the player's light theme (same shapes as the official mark). */
export const brandMarkBlue: string = markBlue;
export const brandLogo = { dark: horizontalOnDark, light: horizontalOnLight } as const;
