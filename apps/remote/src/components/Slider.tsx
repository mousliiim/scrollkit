import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useRef } from 'react';
import { capturePointer, holdTouches } from '../gestures';

export interface SliderProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  /** Keyboard step (arrows); Page Up / Down move ten steps. */
  step: number;
  valueText: string;
  disabled?: boolean;
  className?: string;
  /** While dragging (and for each key press). */
  onInput(value: number): void;
  /** When the finger lifts or a key was pressed: the value to commit. */
  onCommit?(value: number): void;
  onStart?(): void;
}

/**
 * A touch slider: the whole 44px-high row responds (a tap jumps there, a drag follows the finger, with pointer
 * capture so it keeps working outside the track), the value is exposed as an ARIA slider with keyboard steps.
 * Native range inputs on iOS only move by grabbing the small thumb.
 */
export function Slider({
  id,
  label,
  value,
  min,
  max,
  step,
  valueText,
  disabled,
  className,
  onInput,
  onCommit,
  onStart,
}: SliderProps) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const last = useRef(value);
  // iOS Safari would otherwise scroll the page during a drag and cancel the pointer.
  useEffect(() => (track.current ? holdTouches(track.current) : undefined), []);
  const span = max - min || 1;
  const ratio = Math.min(1, Math.max(0, (value - min) / span));

  const valueAt = (clientX: number) => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect?.width) return value;
    return min + Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * span;
  };

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    capturePointer(event.currentTarget, event.pointerId);
    dragging.current = true;
    onStart?.();
    last.current = valueAt(event.clientX);
    onInput(last.current);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    last.current = valueAt(event.clientX);
    onInput(last.current);
  };
  const up = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (commit) {
      last.current = valueAt(event.clientX);
      onInput(last.current);
    }
    onCommit?.(last.current);
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowRight: step,
      ArrowUp: step,
      ArrowLeft: -step,
      ArrowDown: -step,
      PageUp: step * 10,
      PageDown: -step * 10,
    };
    let next: number | undefined;
    if (event.key in moves) next = value + (moves[event.key] ?? 0);
    else if (event.key === 'Home') next = min;
    else if (event.key === 'End') next = max;
    if (next === undefined || disabled) return;
    event.preventDefault();
    next = Math.min(max, Math.max(min, next));
    onStart?.();
    onInput(next);
    onCommit?.(next);
  };

  return (
    <div
      ref={track}
      id={id}
      className={className ? `slider ${className}` : 'slider'}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value * 100) / 100}
      aria-valuetext={valueText}
      aria-disabled={disabled || undefined}
      style={{ '--ratio': ratio } as CSSProperties}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={event => up(event, true)}
      onPointerCancel={event => up(event, false)}
      onLostPointerCapture={event => up(event, false)}
      onKeyDown={key}
    >
      <span className="slider-track" aria-hidden="true">
        <span className="slider-fill" />
        <span className="slider-thumb" />
      </span>
    </div>
  );
}
