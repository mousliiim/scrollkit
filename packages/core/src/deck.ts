/**
 * The media deck: a vertical feed of native `<video>` elements.
 *
 * Only the active clip and its neighbours (±{@link RADIUS}) are mounted; spacer elements keep the scroll
 * height of the whole feed so native scroll snapping works. Everything that changes at media rate
 * (progress, rate ramps, loops) uses the media element APIs directly; the view is notified through
 * {@link DeckView} and never drives playback itself.
 */
import type { Clip } from '@scrollkit/protocol';
import { readFlag, readSetting, saveSetting } from '@scrollkit/storage';
import { type CaptionSource, embeddedCaptions } from './captions';
import { createRateRamp, normalizeRate } from './rate';
import { pickVariant, QUALITY_STEPS, type QualityPreference } from './variants';

const RADIUS = 2;

const errorName = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'name' in error ? error.name : undefined;

/**
 * Plain text of a cue. Cues can belong to another window once the player moves to Picture-in-Picture,
 * so this reads their members instead of checking `instanceof VTTCue`.
 */
function cueText(cue: TextTrackCue): string {
  if ('getCueAsHTML' in cue && typeof cue.getCueAsHTML === 'function') {
    const fragment: unknown = cue.getCueAsHTML();
    if (
      typeof fragment === 'object' &&
      fragment !== null &&
      'textContent' in fragment &&
      typeof fragment.textContent === 'string'
    ) {
      return fragment.textContent;
    }
  }
  return 'text' in cue && typeof cue.text === 'string' ? cue.text : '';
}

export interface LoopRange {
  start: number;
  end?: number;
}

/** What the deck needs from the player view. */
export interface DeckView {
  host: HTMLElement;
  track: HTMLElement;
  playback(video: HTMLVideoElement, muted: boolean): void;
  actualSpeed(rate: number): void;
  speed(rate: number): void;
  captions(available: boolean, enabled: boolean): void;
  loop(loop: LoopRange | undefined, duration: number): void;
  navigate(previous: boolean, next: boolean): void;
  post(clip?: Clip): void;
  downloading(active: boolean, hasVideo?: boolean): void;
  message(text: string): void;
  quality(options: [value: string, label: string][], selected: string, label: string): void;
  autoNext(enabled: boolean): void;
}

export interface DeckEvents {
  /** A clip became active. */
  onSlide(clip: Clip, index: number): void;
  /** Progress or playback state of the active video changed. */
  onPlayback(video: HTMLVideoElement | undefined): void;
  /** Auto-next reached the end of the loaded clips. */
  onEnd?(): void;
  /** Something the remote mirrors changed (play state, seek, rate, captions…). */
  onSync?(): void;
}

export interface CaptionsState {
  available: boolean;
  enabled: boolean;
  cue: string;
}

export interface MediaDeck {
  clip(): Clip | undefined;
  /** The clip `offset` positions away from the active one (next: 1, previous: -1), if loaded. */
  neighbor(offset: number): Clip | undefined;
  /** Position of a clip key in the loaded feed, or -1. */
  find(key: string): number;
  video(): HTMLVideoElement | undefined;
  index(): number;
  seekVersion(): number;
  update(clips: Clip[]): void;
  reset(): void;
  jump(position?: number, behavior?: ScrollBehavior): void;
  onScroll(): void;
  step(direction: number): boolean;
  toggleAutoNext(): void;
  autoNext(): boolean;
  captions(): CaptionsState;
  toggleCaptions(): void;
  /** Turns captions on or off (when the active clip has some). */
  setCaptions(enabled: boolean): void;
  /** Asks the caption source again for every mounted clip (its choice of track changed, e.g. a translation). */
  reloadCaptions(): void;
  togglePlay(): void;
  seek(time: number): void;
  scrub(change: number): void;
  setQuality(value: QualityPreference): void;
  setRate(target: number): void;
  previewRate(value: number | undefined): void;
  rate(): number;
  isMuted(): boolean;
  screenAudio(enabled: boolean): void;
  toggleMute(): void;
  setVolume(value: number): void;
  loop(point: 'start' | 'end' | 'clear'): void;
  /** Moves the player to another document (Document Picture-in-Picture) without losing playback. */
  move(moveRoot: () => void): void;
  download(): Promise<void>;
}

interface Slide {
  clip: Clip;
  frame: HTMLDivElement;
  video: HTMLVideoElement;
  startedAt: number;
  /** Removes every listener of this slide when it is released. */
  listeners: AbortController;
  loop?: LoopRange | undefined;
  loopFrame?: number | undefined;
  stalled?: boolean;
  captionTrack?: TextTrack | undefined;
  captionSource?: string | undefined;
  captionJob?: Promise<void> | undefined;
  /** The track came from the caption source: never fall back to the video's other tracks after a reload. */
  captionLoaded?: boolean;
  /** The track the caption source just loaded, adopted by the next `updateCaptions`. */
  loadedTrack?: TextTrack | undefined;
}

export function createMediaDeck(
  view: DeckView,
  { onSlide, onPlayback, onEnd = () => {}, onSync = () => {} }: DeckEvents,
  captionSource: CaptionSource<Clip>,
): MediaDeck {
  const { track } = view;
  const doc = track.ownerDocument;
  const before = doc.createElement('div');
  const after = doc.createElement('div');
  before.className = after.className = 'track-space';
  track.append(before, after);
  const mounted = new Map<number, Slide>();
  const resume = new Map<string, { time: number; loop: LoopRange | undefined }>();
  const rateRamp = createRateRamp();
  let clips: Clip[] = [];
  let index = -1;
  const clip = (): Clip | undefined => clips[index];
  const active = (): Slide | undefined => mounted.get(index);
  const video = (): HTMLVideoElement | undefined => active()?.video;
  let quality: QualityPreference = readSetting('quality', 'auto');
  let autoNext = readFlag('auto-next');
  let waitingForNext: HTMLVideoElement | undefined;
  let showCaptions = readFlag('captions');
  /** Bumped by `reloadCaptions`: loads started before it are stale. */
  let captionGeneration = 0;
  let rate = 1;
  let previewRate: number | undefined;
  let muted = false;
  let volume = 1;
  let screenAudio = false;
  let autoCap = 720;
  let smoothClips = 0;
  let lastDrop = Number.NEGATIVE_INFINITY;
  let downloadPending = false;
  let seekVersion = 0;
  const pick = (item: Clip) => pickVariant(item, quality, autoCap);
  const isMuted = () => (screenAudio ? muted : (video()?.muted ?? muted));
  const targetRate = () => previewRate ?? rate;

  function play(element: HTMLVideoElement | undefined): void {
    if (!element) return;
    element.play().catch((error: unknown) => {
      if (errorName(error) !== 'NotAllowedError' || element !== video() || element.muted) return;
      // Autoplay with sound was blocked: keep playing muted, the user can unmute.
      element.muted = true;
      element.play().catch(() => {});
    });
  }

  function stopLoop(slide: Slide | undefined): void {
    if (slide?.loopFrame === undefined) return;
    slide.video.cancelVideoFrameCallback(slide.loopFrame);
    slide.loopFrame = undefined;
  }

  function watchLoop(slide: Slide): void {
    const { video: element, loop } = slide;
    if (element !== video() || element.paused || loop?.end === undefined || slide.loopFrame !== undefined) return;
    const end = loop.end;
    slide.loopFrame = element.requestVideoFrameCallback((_, frame) => {
      slide.loopFrame = undefined;
      if (element !== video() || element.paused || slide.loop !== loop) return;
      if (!element.seeking && (frame.mediaTime >= end || element.currentTime < loop.start - 0.08)) {
        element.currentTime = loop.start;
      }
      watchLoop(slide);
    });
  }

  function renderMedia(): void {
    const element = video();
    if (!element) return;
    view.playback(element, isMuted());
    onPlayback(element);
  }

  function updateQuality(): void {
    const item = clip();
    const options: [string, string][] = [...new Set(item?.variants.map(variant => variant.label))].map(label => [label, label]);
    const auto = item ? `Auto · ${pickVariant(item, 'auto', autoCap).label}` : 'Auto';
    const selected = quality === 'auto' || quality === 'best' || !item ? quality : pick(item).label;
    const label = selected === 'auto' ? auto : selected === 'best' ? 'Best' : selected;
    view.quality([['auto', auto], ['best', 'Best'], ...options], selected, label);
  }

  function setQuality(value: QualityPreference): void {
    quality = value;
    saveSetting('quality', value);
    for (const slide of mounted.values()) {
      const element = slide.video;
      const url = pick(slide.clip).url;
      if (element.src === url) continue;
      const time = element.currentTime;
      const isActive = element === video();
      const playing = isActive && !element.paused;
      element.src = url;
      element.currentTime = time;
      if (isActive) rateRamp.snap(element, targetRate());
      if (playing) play(element);
    }
    updateQuality();
  }

  /** Steps the automatic quality down after buffering while playing. */
  function adapt(slide: Slide): void {
    const element = slide.video;
    const now = performance.now();
    if (
      quality !== 'auto' ||
      element !== video() ||
      element.seeking ||
      element.currentTime < 0.6 ||
      now - slide.startedAt < 1500 ||
      now - lastDrop < 5000
    ) {
      return;
    }
    const current = Number.parseInt(pick(slide.clip).label, 10);
    const lower = pickVariant(slide.clip, 'auto', current - 1);
    if (!(current > QUALITY_STEPS[0]) || lower.url === element.src) return;
    slide.stalled = true;
    smoothClips = 0;
    lastDrop = now;
    autoCap = current - 1;
    setQuality('auto');
  }

  function createFrame(item: Clip, position: number): Slide {
    const frame = doc.createElement('div');
    frame.className = 'frame';
    frame.dataset.index = String(position);
    const element = doc.createElement('video');
    Object.assign(element, { playsInline: true, preload: 'auto', poster: item.poster || '', preservesPitch: true });
    frame.append(element);
    const remembered = resume.get(item.key);
    const listeners = new AbortController();
    const { signal } = listeners;
    const slide: Slide = { clip: item, frame, video: element, startedAt: performance.now(), loop: remembered?.loop, listeners };
    element.loop = !autoNext || slide.loop?.end !== undefined;
    element.textTracks.addEventListener(
      'addtrack',
      () => {
        if (active() === slide) updateCaptions(slide);
      },
      { signal },
    );
    element.addEventListener(
      'ended',
      () => {
        if (element === video() && autoNext && slide.loop?.end === undefined) advanceOnEnd(element);
      },
      { signal },
    );
    if (remembered?.time) {
      element.addEventListener(
        'loadedmetadata',
        () => {
          if (element.currentTime === 0) element.currentTime = Math.min(remembered.time, Math.max(0, element.duration - 0.1));
        },
        { once: true, signal },
      );
    }
    frame.addEventListener(
      'click',
      () => {
        if (element === video()) togglePlay();
      },
      { signal },
    );
    for (const type of ['play', 'durationchange', 'timeupdate', 'volumechange'] as const) {
      element.addEventListener(
        type,
        () => {
          if (element !== video()) return;
          renderMedia();
          if (type !== 'timeupdate') onSync();
        },
        { signal },
      );
    }
    for (const type of ['playing', 'pause', 'waiting', 'seeking', 'seeked', 'emptied'] as const) {
      element.addEventListener(
        type,
        () => {
          if (element !== video()) return;
          if (type === 'seeking') seekVersion++;
          if (type === 'playing' || type === 'seeked') slide.startedAt = performance.now();
          if (element.paused) {
            rateRamp.snap(element, targetRate());
            stopLoop(slide);
          } else watchLoop(slide);
          if (type === 'waiting') adapt(slide);
          renderMedia();
          onSync();
        },
        { signal },
      );
    }
    element.addEventListener(
      'ratechange',
      () => {
        if (element !== video()) return;
        view.actualSpeed(element.playbackRate);
        onSync();
      },
      { signal },
    );
    element.addEventListener(
      'loadedmetadata',
      () => {
        if (element === video()) view.loop(slide.loop, element.duration);
      },
      { signal },
    );
    element.addEventListener(
      'error',
      () => {
        if (element === video()) view.message('This video couldn’t play.');
      },
      { signal },
    );
    element.src = pick(item).url;
    return slide;
  }

  function release(position: number, slide: Slide): void {
    stopLoop(slide);
    if (slide.video.currentTime > 0 || slide.loop) {
      resume.set(slide.clip.key, { time: slide.video.currentTime, loop: slide.loop });
      if (resume.size > 300) {
        const oldest = resume.keys().next();
        if (!oldest.done) resume.delete(oldest.value);
      }
    }
    slide.listeners.abort();
    slide.video.pause();
    slide.frame.remove();
    slide.video.removeAttribute('src');
    slide.video.load();
    mounted.delete(position);
  }

  function syncFrames(): void {
    if (index < 0) return;
    const first = Math.max(0, index - RADIUS);
    const last = Math.min(clips.length - 1, index + RADIUS);
    before.style.height = `${first * 100}%`;
    after.style.height = `${(clips.length - last - 1) * 100}%`;
    for (const [position, slide] of mounted) {
      if (position < first || position > last) release(position, slide);
    }
    let anchor: HTMLElement = after;
    for (let position = last; position >= first; position--) {
      let slide = mounted.get(position);
      const item = clips[position];
      if (!slide && item) {
        slide = createFrame(item, position);
        mounted.set(position, slide);
      }
      if (!slide) continue;
      if (slide.frame.nextElementSibling !== anchor) track.insertBefore(slide.frame, anchor);
      anchor = slide.frame;
    }
    view.navigate(index > 0, index + 1 < clips.length);
  }

  function jump(position = index, behavior: ScrollBehavior = 'instant'): void {
    track.scrollTo({ top: Math.max(0, position) * track.clientHeight, behavior });
  }

  function focus(position: number): void {
    if (!clips[position] || index === position) return;
    const prior = active();
    stopLoop(prior);
    if (prior && quality === 'auto' && !prior.stalled && prior.video.currentTime > 3 && ++smoothClips >= 3) {
      // Three smooth clips in a row: allow the next quality step, up to the screen's physical height.
      const owner = doc.defaultView;
      const screen = owner ? Math.max(720, owner.innerHeight * owner.devicePixelRatio) : 720;
      autoCap = Math.min(QUALITY_STEPS.find(step => step > autoCap) ?? autoCap, screen);
      smoothClips = 0;
    }
    index = position;
    waitingForNext = undefined;
    previewRate = undefined;
    if (prior) {
      prior.frame.classList.remove('is-active');
      prior.video.pause();
    }
    syncFrames();
    if (Math.abs(track.scrollTop - index * track.clientHeight) > track.clientHeight) jump();
    const slide = active();
    if (!slide) return;
    const element = slide.video;
    slide.frame.classList.add('is-active');
    updateCaptions(slide);
    element.muted = muted || screenAudio;
    element.volume = volume;
    rateRamp.snap(element, rate);
    view.actualSpeed(element.playbackRate);
    view.post(slide.clip);
    // Right after the post card: the replies, history and remote follow the same clip even if a later view
    // update fails.
    onSlide(slide.clip, index);
    view.downloading(downloadPending);
    view.playback(element, isMuted());
    view.loop(slide.loop, element.duration);
    view.message('');
    updateQuality();
    play(element);
  }

  function updateCaptions(slide: Slide | undefined): void {
    const element = slide?.video;
    const textTrack =
      element && (slide.captionTrack ?? slide.loadedTrack ?? (slide.captionLoaded ? undefined : embeddedCaptions(element)));
    if (slide && textTrack) {
      textTrack.mode = showCaptions ? 'showing' : 'disabled';
      if (slide.captionTrack !== textTrack) textTrack.addEventListener('cuechange', onSync, { signal: slide.listeners.signal });
      slide.captionTrack = textTrack;
    }
    view.captions(Boolean(textTrack || slide?.captionSource), Boolean(textTrack && showCaptions));
    if (!slide || !element || textTrack || slide.captionJob) return;
    if (slide.captionSource === undefined) {
      slide.captionJob = captionSource
        .find(slide.clip, element.ownerDocument)
        .catch(() => '')
        .then(url => {
          slide.captionSource = url;
          slide.captionJob = undefined;
          if (active() === slide) {
            updateCaptions(slide);
            onSync();
          }
        });
    } else if (slide.captionSource && showCaptions) {
      const generation = captionGeneration;
      const job: Promise<void> = captionSource
        .load(element, slide.captionSource)
        .catch(() => undefined)
        .then(loaded => {
          if (generation !== captionGeneration) {
            // Reloaded meanwhile: this answer is stale, the slide asks again.
            if (loaded) {
              // The source may hand the same track out again: never hide the one now shown.
              if (loaded !== slide.captionTrack) loaded.mode = 'disabled';
              slide.captionLoaded = true;
            }
            if (slide.captionJob === job) slide.captionJob = undefined;
            if (active() === slide) updateCaptions(slide);
            return;
          }
          if (!loaded) slide.captionSource = '';
          else {
            slide.captionLoaded = true;
            slide.loadedTrack = loaded;
          }
          slide.captionJob = undefined;
          if (active() === slide) {
            updateCaptions(slide);
            onSync();
          }
        });
      slide.captionJob = job;
    }
  }

  function setCaptions(enabled: boolean): void {
    const slide = active();
    if (!slide?.captionTrack && !slide?.captionSource) return;
    if (showCaptions === enabled) return;
    showCaptions = enabled;
    saveSetting('captions', showCaptions);
    updateCaptions(slide);
    onSync();
  }

  function togglePlay(): void {
    const element = video();
    waitingForNext = undefined;
    if (element?.paused) play(element);
    else element?.pause();
  }

  function seek(time: number): void {
    const element = video();
    if (!element || !Number.isFinite(element.duration)) return;
    element.currentTime = Math.max(0, Math.min(element.duration, time));
    renderMedia();
  }

  function step(direction: number): boolean {
    const next = index + direction;
    if (!clips[next]) return false;
    focus(next);
    jump(next);
    return true;
  }

  function advanceOnEnd(element: HTMLVideoElement): void {
    if (step(1)) return;
    waitingForNext = element;
    onEnd();
  }

  function toggleAutoNext(): void {
    autoNext = !autoNext;
    saveSetting('auto-next', autoNext);
    view.autoNext(autoNext);
    for (const slide of mounted.values()) slide.video.loop = !autoNext || slide.loop?.end !== undefined;
    const current = video();
    if (!autoNext) waitingForNext = undefined;
    else if (current?.ended) advanceOnEnd(current);
    onSync();
  }

  view.autoNext(autoNext);

  return {
    clip,
    neighbor: offset => (index >= 0 ? clips[index + offset] : undefined),
    find: key => clips.findIndex(item => item.key === key),
    video,
    seekVersion: () => seekVersion,
    index: () => Math.max(0, index),
    update(items) {
      clips = items;
      if (index < 0 && clips.length) focus(0);
      else if (!(autoNext && waitingForNext?.ended && waitingForNext === video() && step(1))) syncFrames();
    },
    reset() {
      rateRamp.cancel();
      index = -1;
      waitingForNext = undefined;
      for (const [position, slide] of mounted) release(position, slide);
      resume.clear();
      clips = [];
      before.style.height = after.style.height = '0px';
      view.post();
      view.captions(false, false);
      view.loop(undefined, 0);
      view.navigate(false, false);
      rate = 1;
      previewRate = undefined;
      view.speed(rate);
      view.actualSpeed(rate);
      updateQuality();
      jump(0);
    },
    jump,
    onScroll() {
      if (track.clientHeight && index >= 0) focus(Math.round(track.scrollTop / track.clientHeight));
    },
    step,
    toggleAutoNext,
    autoNext: () => autoNext,
    captions() {
      const slide = active();
      const cues = slide?.captionTrack?.activeCues;
      return {
        available: Boolean(slide?.captionTrack || slide?.captionSource),
        enabled: showCaptions,
        cue: showCaptions && cues ? Array.from(cues, cueText).join('\n') : '',
      };
    },
    toggleCaptions() {
      setCaptions(!showCaptions);
    },
    setCaptions,
    reloadCaptions() {
      captionGeneration++;
      for (const slide of mounted.values()) {
        if (!slide.captionLoaded || !slide.captionTrack) continue;
        slide.captionTrack.mode = 'disabled';
        slide.captionTrack = undefined;
        slide.loadedTrack = undefined;
        slide.captionJob = undefined;
      }
      updateCaptions(active());
      onSync();
    },
    togglePlay,
    seek,
    setQuality,
    scrub: change => seek((video()?.currentTime ?? 0) + change),
    setRate(target) {
      const next = normalizeRate(target);
      if (next === rate && previewRate === undefined) return;
      rate = next;
      previewRate = undefined;
      rateRamp.set(video(), rate);
      view.speed(rate);
    },
    previewRate(value) {
      if (value === undefined && previewRate === undefined) return;
      previewRate = value === undefined ? undefined : normalizeRate(value);
      rateRamp.set(video(), targetRate());
    },
    rate: () => rate,
    isMuted,
    screenAudio(enabled) {
      if (screenAudio === enabled) return;
      muted = isMuted();
      screenAudio = enabled;
      const element = video();
      if (!element) return;
      element.muted = muted || screenAudio;
      renderMedia();
    },
    toggleMute() {
      const element = video();
      if (!element) return;
      if (element.volume === 0) element.volume = volume = 1;
      else {
        muted = !isMuted();
        element.muted = muted || screenAudio;
      }
      renderMedia();
    },
    setVolume(value) {
      const element = video();
      if (!element) return;
      element.volume = volume = value;
      muted = false;
      element.muted = screenAudio;
      renderMedia();
    },
    loop(point) {
      const slide = active();
      const element = slide?.video;
      if (!slide || !element || !Number.isFinite(element.duration) || element.duration <= 0) return;
      if (point === 'end' && element.currentTime < (slide.loop?.start ?? Number.POSITIVE_INFINITY) + 0.25) {
        view.message('Choose an end at least 0.25 s after A.');
        return;
      }
      stopLoop(slide);
      if (point === 'start') slide.loop = { start: element.currentTime };
      else if (point === 'clear') slide.loop = undefined;
      else if (slide.loop) {
        slide.loop = { ...slide.loop, end: element.currentTime };
        element.currentTime = slide.loop.start;
        watchLoop(slide);
      }
      element.loop = !autoNext || slide.loop?.end !== undefined;
      view.loop(slide.loop, element.duration);
    },
    move(moveRoot) {
      const slide = active();
      const element = slide?.video;
      const time = element?.currentTime;
      const playing = element && !element.paused;
      rateRamp.cancel();
      stopLoop(slide);
      moveRoot();
      jump();
      if (element && slide) {
        rateRamp.snap(element, targetRate());
        if (time && element.currentTime !== time) element.currentTime = time;
        if (playing && element.paused) play(element);
        else if (playing) watchLoop(slide);
      }
      onPlayback(element);
    },
    async download() {
      const item = clip();
      if (!item || downloadPending) return;
      downloadPending = true;
      view.downloading(true);
      try {
        const response = await fetch(pick(item).url);
        if (!response.ok) throw new Error('Download failed');
        const downloader = view.host.ownerDocument.createElement('a');
        const url = URL.createObjectURL(await response.blob());
        downloader.href = url;
        downloader.download = `${item.user || 'x'}-${item.postId}.mp4`;
        downloader.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      } catch {
        view.message('Couldn’t download this video.');
      } finally {
        downloadPending = false;
        view.downloading(false, Boolean(clip()));
      }
    },
  };
}
