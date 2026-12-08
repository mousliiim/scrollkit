import { Dialog, LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { type PointerEvent, type ReactNode, useEffect, useRef } from 'react';
import { capturePointer, holdTouches } from '../gestures';

/** A downward drag of the sheet's head longer than this closes it. */
const CLOSE_DRAG = 90;

export interface SheetProps {
  id: string;
  title: string;
  open: boolean;
  onClose(): void;
  children: ReactNode;
  /** Extra line under the title (context, count). */
  meta?: ReactNode;
}

/**
 * Bottom sheet on the native `<dialog>`: the browser traps focus, closes on Escape and returns focus to the button
 * that opened it. The head carries the context's name and a close button within thumb reach; dragging the head
 * down closes the sheet too. Content renders only while open, so a closed sheet costs nothing.
 */
export function Sheet({ id, title, open, onClose, children, meta }: SheetProps) {
  const { t } = useLanguage();
  const drag = useRef<{ start: number; dy: number } | undefined>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLElement>(null);
  useEffect(() => (open && head.current ? holdTouches(head.current) : undefined), [open]);

  // A tap on the dimmed backdrop (the dialog itself, outside the panel) closes the sheet.
  useEffect(() => {
    const dialog = panel.current?.parentElement;
    if (!dialog) return;
    const click = (event: MouseEvent) => {
      if (event.target === dialog) onClose();
    };
    dialog.addEventListener('click', click);
    return () => dialog.removeEventListener('click', click);
  }, [onClose]);

  const move = (event: PointerEvent<HTMLElement>) => {
    if (!drag.current || !panel.current) return;
    drag.current.dy = Math.max(0, event.clientY - drag.current.start);
    panel.current.style.transform = drag.current.dy ? `translateY(${drag.current.dy}px)` : '';
  };
  const end = () => {
    const dy = drag.current?.dy ?? 0;
    drag.current = undefined;
    if (panel.current) panel.current.style.transform = '';
    if (dy > CLOSE_DRAG) onClose();
  };

  return (
    <Dialog id={id} className="sheet" labelledBy={`${id}-title`} open={open} onClose={onClose}>
      <div ref={panel} className="sheet-panel">
        <header
          ref={head}
          className="sheet-head"
          onPointerDown={event => {
            if ((event.target as Element).closest('button')) return;
            capturePointer(event.currentTarget, event.pointerId);
            drag.current = { start: event.clientY, dy: 0 };
          }}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        >
          <span className="sheet-grip" aria-hidden="true" />
          <div className="sheet-title">
            <h2 id={`${id}-title`}>{title}</h2>
            {meta ? <span className="sheet-meta">{meta}</span> : null}
          </div>
          <form method="dialog">
            <button type="submit" className="icon-button" aria-label={t('Fermer')}>
              <LucideIcon name="close" />
            </button>
          </form>
        </header>
        <div className="sheet-body">{open ? children : null}</div>
      </div>
    </Dialog>
  );
}
