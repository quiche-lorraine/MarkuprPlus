/**
 * ConfirmDialog - in-app confirmation before a workspace action replaces work
 */

import React, { useEffect, useId } from 'react';
import {
  isTopmostContainedDialog,
  useContainedDialogFocus,
} from '../hooks/useContainedDialogFocus';

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps): React.ReactElement {
  const dialogRef = useContainedDialogFocus<HTMLDivElement>(true);
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dialogRef.current && isTopmostContainedDialog(dialogRef.current)) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel, dialogRef]);

  return (
    <div className="ws-dialog-layer">
      <div className="ws-dialog-backdrop" onClick={onCancel} />
      <div
        ref={dialogRef}
        className="ws-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        tabIndex={-1}
      >
        <h3 id={titleId} className="ws-dialog__title">{title}</h3>
        <p id={messageId} className="ws-dialog__message">{message}</p>
        <div className="ws-dialog__actions">
          <button type="button" className="ws-btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="ws-btn ws-btn--primary" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export default ConfirmDialog;
