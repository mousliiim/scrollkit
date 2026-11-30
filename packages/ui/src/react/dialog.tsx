import { type ReactNode, useEffect, useRef } from 'react';

export interface DialogProps {
  id: string;
  className?: string;
  labelledBy: string;
  open: boolean;
  onClose(): void;
  children: ReactNode;
}

/**
 * Modal dialog on the native `<dialog>` element: focus trapping, Escape and the backdrop come from the
 * browser, which every supported phone browser implements. Close buttons use `<form method="dialog">`.
 */
export function Dialog({ id, className, labelledBy, open, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} id={id} className={className} aria-labelledby={labelledBy} onClose={onClose}>
      {children}
    </dialog>
  );
}
