/**
 * Player window modes: in-tab overlay, Document Picture-in-Picture mini player, element fullscreen,
 * and "presentation" (the browser window itself made fullscreen, requested from the phone remote).
 */
import { readSetting, saveSetting } from '@scrollkit/storage';
import type { MediaDeck } from './deck';
import type {} from './picture-in-picture';

export const MINI_PLAYER_SIZES = {
  compact: { width: 360, landscape: 370, portrait: 475 },
  balanced: { width: 460, landscape: 430, portrait: 590 },
  large: { width: 620, landscape: 560, portrait: 725 },
} as const;
export type MiniPlayerSize = keyof typeof MINI_PLAYER_SIZES;
const SIZE_NAMES: readonly MiniPlayerSize[] = ['compact', 'balanced', 'large'];
export type VideoFit = 'contain' | 'fill';

const isSize = (value: unknown): value is MiniPlayerSize => typeof value === 'string' && Object.hasOwn(MINI_PLAYER_SIZES, value);

export const SPLIT_RANGE = [24, 72] as const;
export const clampSplit = (value: number) => Math.min(SPLIT_RANGE[1], Math.max(SPLIT_RANGE[0], Math.round(value)));

/** What the window controller needs from the player view. */
export interface WindowView {
  host: HTMLElement;
  shadow: ShadowRoot;
  stage: HTMLElement;
  float: HTMLButtonElement;
  floating(active: boolean, supported: boolean): void;
  windowSettings(size: MiniPlayerSize, fit: VideoFit, split?: number): void;
  focus(): void;
  dismissMenu(restore?: boolean): boolean;
  placeMenu(): void;
  presentation(enabled: boolean): void;
  full(active: boolean): void;
  message(text: string): void;
}

/** Window presentation requests, handled by the service worker (chrome.windows). */
export interface PresentationResult {
  active?: boolean;
  restore?: string;
  failed?: boolean;
}
export type Present = (type: 'state' | 'enter' | 'leave', restore?: string) => Promise<PresentationResult | undefined>;

export interface WindowOptions {
  view: WindowView;
  deck: Pick<MediaDeck, 'video' | 'move' | 'jump'>;
  handleKeys: (event: KeyboardEvent) => void;
  isOpen: () => boolean;
  onMove: () => void;
  onFullscreen: (active: boolean) => void;
  present: Present;
}

export interface PlayerWindow {
  toggle(): Promise<void>;
  resize(name: string): void;
  fullscreen(): Promise<void>;
  remoteFullscreen(enabled?: boolean): Promise<void>;
  presenting(): boolean;
  fullscreenActive(): boolean;
  fullscreenFailed(): boolean;
  active(): boolean;
  focus(): void;
  closeMini(): void;
  resizeNext(): void;
  fit(value: string): void;
  toggleFit(): void;
  split(value: number, commit: boolean): void;
}

export function createPlayerWindow({
  view,
  deck,
  handleKeys,
  isOpen,
  onMove,
  onFullscreen,
  present,
}: WindowOptions): PlayerWindow {
  const pip = window.documentPictureInPicture;
  const supported = Boolean(pip);
  let floating: Window | undefined;
  let changing = false;
  let presentation = false;
  let presenting = false;
  let presentationFailed = false;
  let restoreWindow: string | undefined;
  const savedSize = readSetting('pip-size', 'balanced');
  let size: MiniPlayerSize = isSize(savedSize) ? savedSize : 'balanced';
  let fit: VideoFit = readSetting('video-fit', 'contain') === 'fill' ? 'fill' : 'contain';
  const initialSplit = clampSplit(Number(readSetting('split', '40')) || 40);
  view.floating(false, supported);
  view.windowSettings(size, fit, initialSplit);

  function dimensions(name: MiniPlayerSize): { width: number; height: number } {
    const video = deck.video();
    const preset = MINI_PLAYER_SIZES[name];
    const landscape = video !== undefined && video.videoWidth > video.videoHeight;
    return { width: preset.width, height: landscape ? preset.landscape : preset.portrait };
  }

  function move(doc: Document, mini: boolean): void {
    view.floating(mini, supported);
    deck.move(() => doc.body.append(view.host));
    if (isOpen()) view.focus();
    onMove();
  }

  function align(): void {
    deck.jump();
    view.placeMenu();
  }

  function resize(name: string): void {
    if (!floating || !isSize(name)) return;
    const { width, height } = dimensions(name);
    try {
      const frameWidth = Math.max(0, floating.outerWidth - floating.innerWidth);
      const frameHeight = Math.max(0, floating.outerHeight - floating.innerHeight);
      floating.resizeTo(width + frameWidth, height + frameHeight);
      size = name;
      saveSetting('pip-size', size);
      view.windowSettings(size, fit);
    } catch {
      view.message('Drag an edge of the window to resize it.');
    }
  }

  async function toggle(): Promise<void> {
    if (floating) {
      floating.close();
      return;
    }
    if (changing || !pip || view.shadow.fullscreenElement) return;
    changing = view.float.disabled = true;
    try {
      const mini = await pip.requestWindow(dimensions(size));
      if (!isOpen()) {
        mini.close();
        return;
      }
      floating = mini;
      mini.document.title = 'ScrollKit';
      mini.addEventListener('keydown', handleKeys, true);
      mini.addEventListener('resize', align);
      mini.addEventListener(
        'pagehide',
        () => {
          floating = undefined;
          move(document, false);
        },
        { once: true },
      );
      move(mini.document, true);
    } catch {
      if (isOpen()) view.message('The mini player couldn’t open.');
    } finally {
      changing = view.float.disabled = false;
    }
  }

  async function fullscreen(): Promise<void> {
    if (floating) return;
    if (presentation) return remoteFullscreen(false);
    view.dismissMenu();
    try {
      if (view.shadow.fullscreenElement) await document.exitFullscreen();
      else await view.stage.requestFullscreen();
    } catch {
      if (isOpen()) view.message('Fullscreen isn’t available.');
    }
  }

  function setPresentation(enabled: boolean): void {
    presentation = enabled;
    view.presentation(enabled);
    align();
    onFullscreen(presentation || Boolean(view.shadow.fullscreenElement));
  }

  async function remoteFullscreen(enabled = !(presentation || view.shadow.fullscreenElement)): Promise<void> {
    if (presenting) return;
    presentationFailed = false;
    presenting = true;
    try {
      view.dismissMenu();
      if (!enabled && view.shadow.fullscreenElement) await document.exitFullscreen();
      else if (enabled) {
        floating?.close();
        const result = await present('enter');
        if (!result?.active) throw new Error('Fullscreen failed');
        restoreWindow = result.restore;
        if (isOpen()) setPresentation(true);
        else await present('leave', restoreWindow);
      } else if (presentation) {
        if ((await present('leave', restoreWindow))?.failed) throw new Error('Fullscreen failed');
        setPresentation(false);
      }
    } catch {
      presentationFailed = true;
      if (isOpen()) view.message('Fullscreen isn’t available.');
    } finally {
      presenting = false;
    }
  }

  window.addEventListener('resize', () => {
    if (isOpen() && !floating) align();
    if (presentation && !presenting) {
      present('state')
        .then(result => {
          if (result?.active === false && !presenting) setPresentation(false);
        })
        .catch(() => {});
    }
  });
  document.addEventListener('fullscreenchange', () => {
    if (!isOpen()) return;
    align();
    const full = presentation || Boolean(view.shadow.fullscreenElement);
    view.full(full);
    onFullscreen(full);
    view.focus();
  });

  function setFit(value: string): void {
    if (value !== 'contain' && value !== 'fill') return;
    fit = value;
    saveSetting('video-fit', value);
    view.windowSettings(size, fit);
  }

  return {
    toggle,
    resize,
    fullscreen,
    remoteFullscreen,
    presenting: () => presentation,
    fullscreenActive: () => presentation || Boolean(view.shadow.fullscreenElement),
    fullscreenFailed: () => presentationFailed,
    active: () => Boolean(floating),
    focus: () => floating?.focus(),
    closeMini: () => floating?.close(),
    resizeNext: () => resize(SIZE_NAMES[(SIZE_NAMES.indexOf(size) + 1) % SIZE_NAMES.length] ?? 'balanced'),
    fit: setFit,
    toggleFit: () => setFit(fit === 'fill' ? 'contain' : 'fill'),
    split(value, commit) {
      align();
      if (commit) saveSetting('split', value);
    },
  };
}
