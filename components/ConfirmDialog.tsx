'use client';

import { type ReactNode, useEffect, useId, useRef } from 'react';
import { ErrorNote } from './Feedback';

interface Props {
  open: boolean;
  title: string;
  confirmLabel: string;
  pending: boolean;
  danger?: boolean;
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}

export function ConfirmDialog({ open, title, confirmLabel, pending, danger = false, error, onConfirm, onClose, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}>
      {open && (
        <>
          <div className="dialog-head">
            <h2 id={titleId}>{title}</h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              Close
            </button>
          </div>
          <div className="dialog-body">
            {children}
            <ErrorNote error={error} />
          </div>
          <div className="dialog-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className={`btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`} disabled={pending} onClick={onConfirm}>
              {pending ? 'Working' : confirmLabel}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
