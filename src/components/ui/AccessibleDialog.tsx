import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/cn';

const focusSelector =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export const AccessibleDialog = ({
  open,
  title,
  description,
  onClose,
  children,
  triggerRef,
  hideHeader = false,
  panelClassName,
  contentClassName,
}: {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
  children: React.ReactNode;
  triggerRef: React.RefObject<HTMLElement | null>;
  hideHeader?: boolean;
  panelClassName?: string;
  contentClassName?: string;
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dialogId = useId();
  const titleId = `${dialogId}-title`;
  const descriptionId = `${dialogId}-description`;

  useEffect(() => {
    if (!open) {
      return;
    }

    const target = dialogRef.current;
    const triggerElement = triggerRef.current;
    if (!target) {
      return;
    }

    const focusable = Array.from(target.querySelectorAll<HTMLElement>(focusSelector));
    focusable[0]?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }

      if (event.key !== 'Tab') {
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (!first || !last) {
        return;
      }

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      triggerElement?.focus();
    };
  }, [open, onClose, triggerRef]);

  if (!open) {
    return null;
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className={cn(
          'w-full max-w-xl rounded-panel border border-border-muted bg-surface-elevated p-5',
          panelClassName,
        )}
      >
        <h2 id={titleId} className={cn('heading-2 text-primary', hideHeader && 'sr-only')}>
          {title}
        </h2>
        <p id={descriptionId} className={cn('mt-2 text-muted', hideHeader && 'sr-only')}>
          {description}
        </p>
        <div className={cn(!hideHeader && 'mt-4', contentClassName)}>{children}</div>
      </div>
    </div>,
    document.body,
  );
};
