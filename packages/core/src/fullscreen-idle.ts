/**
 * Fullscreen idle timers: controls hide after 4 s without activity, the post caption after 7 s.
 * Deadlines are refreshed by activity without re-arming timers on every pointer move.
 */
const CONTROLS_IDLE_MS = 4000;
const POST_IDLE_MS = 7000;

export interface FullscreenIdleCallbacks {
  onActivity(): void;
  onControlsIdle(): void;
  onPostIdle(): void;
}

export interface FullscreenIdle {
  setActive(value: boolean): void;
  activity(): void;
}

export function createFullscreenIdle({ onActivity, onControlsIdle, onPostIdle }: FullscreenIdleCallbacks): FullscreenIdle {
  let active = false;
  let controlsVisible = false;
  let postVisible = false;
  let controlsDeadline = 0;
  let postDeadline = 0;
  let controlsTimer: ReturnType<typeof setTimeout> | undefined;
  let postTimer: ReturnType<typeof setTimeout> | undefined;

  function armControls(): void {
    if (!active || controlsTimer !== undefined) return;
    controlsTimer = setTimeout(
      () => {
        controlsTimer = undefined;
        if (!active) return;
        if (controlsDeadline - performance.now() > 0) {
          armControls();
          return;
        }
        controlsVisible = false;
        onControlsIdle();
      },
      Math.max(0, controlsDeadline - performance.now()),
    );
  }

  function armPost(): void {
    if (!active || postTimer !== undefined) return;
    postTimer = setTimeout(
      () => {
        postTimer = undefined;
        if (!active) return;
        if (postDeadline - performance.now() > 0) {
          armPost();
          return;
        }
        postVisible = false;
        onPostIdle();
      },
      Math.max(0, postDeadline - performance.now()),
    );
  }

  function activity(): void {
    if (!active) return;
    if (!controlsVisible || !postVisible) onActivity();
    controlsVisible = postVisible = true;
    const now = performance.now();
    controlsDeadline = now + CONTROLS_IDLE_MS;
    postDeadline = now + POST_IDLE_MS;
    armControls();
    armPost();
  }

  function clear(): void {
    clearTimeout(controlsTimer);
    clearTimeout(postTimer);
    controlsTimer = postTimer = undefined;
  }

  return {
    setActive(value) {
      if (active === value) return;
      active = value;
      if (active) activity();
      else {
        controlsVisible = postVisible = false;
        clear();
      }
    },
    activity,
  };
}
