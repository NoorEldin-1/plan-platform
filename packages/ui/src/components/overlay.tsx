'use client';

import { useId, useState, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { Icon } from '../lib/icon';
import { useOverlayBehavior } from '../lib/focus';
import { Portal } from '../lib/portal';
import { usePresence } from '../lib/motion';

interface OverlayBaseProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  closeLabel?: string;
  /** When false, backdrop click and Escape do nothing (use for blocking flows). */
  dismissible?: boolean;
  /** Element to focus on open (defaults to first focusable that is not the close button). */
  initialFocus?: React.RefObject<HTMLElement | null>;
  className?: string;
  width?: string;
}

function useOverlay(props: OverlayBaseProps) {
  const { open, onClose, dismissible = true, initialFocus } = props;
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const { mounted, leaving, onAnimationEnd } = usePresence(open);
  // The panel mounts through <Portal> (after first commit), hence state instead of a ref.
  useOverlayBehavior(panel, open && mounted, dismissible ? onClose : undefined, initialFocus);
  return { panelRef: setPanel, mounted, leaving, onAnimationEnd };
}

/** Centered dialog (reference `.overlay > .modal`). */
export function Modal(props: OverlayBaseProps) {
  const {
    onClose,
    title,
    children,
    footer,
    closeLabel = 'Close',
    dismissible = true,
    className,
    width,
  } = props;
  const { panelRef, mounted, leaving, onAnimationEnd } = useOverlay(props);
  const titleId = `mt${useId().replace(/:/g, '')}`;
  if (!mounted) return null;
  return (
    <Portal>
      <div
        className={cx('overlay', leaving && 'is-leaving')}
        onMouseDown={(e) => {
          if (dismissible && e.target === e.currentTarget) onClose();
        }}
        onAnimationEnd={(e) => e.target === e.currentTarget && onAnimationEnd()}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={cx('modal', className)}
          style={width ? { width: `min(${width},calc(100vw - 32px))` } : undefined}
        >
          <div className="modal-head">
            <h2 className="h2" id={titleId}>
              {title}
            </h2>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={closeLabel}
              title={closeLabel}
              data-close
              onClick={onClose}
            >
              <Icon name="x" />
            </button>
          </div>
          <div className="modal-body">{children}</div>
          {footer ? <div className="modal-foot">{footer}</div> : null}
        </div>
      </div>
    </Portal>
  );
}

/** Side sheet (reference `.drawer-overlay > .drawer`); slides from the inline-end edge. */
export function Drawer(props: OverlayBaseProps) {
  const {
    onClose,
    title,
    children,
    footer,
    closeLabel = 'Close',
    dismissible = true,
    className,
  } = props;
  const { panelRef, mounted, leaving, onAnimationEnd } = useOverlay(props);
  const titleId = `dt${useId().replace(/:/g, '')}`;
  if (!mounted) return null;
  return (
    <Portal>
      <div
        className={cx('overlay drawer-overlay', leaving && 'is-leaving')}
        onMouseDown={(e) => {
          if (dismissible && e.target === e.currentTarget) onClose();
        }}
        onAnimationEnd={(e) => e.target === e.currentTarget && onAnimationEnd()}
      >
        <aside
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={cx('drawer', className)}
        >
          <div
            className="modal-head"
            style={{
              position: 'sticky',
              top: 0,
              background: 'var(--surface)',
              zIndex: 2,
              borderBottom: '1px solid var(--line)',
            }}
          >
            <h2 className="h2" id={titleId}>
              {title}
            </h2>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={closeLabel}
              title={closeLabel}
              data-close
              onClick={onClose}
            >
              <Icon name="x" />
            </button>
          </div>
          <div style={{ padding: '18px 20px' }}>{children}</div>
          {footer ? (
            <div
              className="modal-foot"
              style={{ position: 'sticky', bottom: 0, background: 'var(--surface)' }}
            >
              {footer}
            </div>
          ) : null}
        </aside>
      </div>
    </Portal>
  );
}
