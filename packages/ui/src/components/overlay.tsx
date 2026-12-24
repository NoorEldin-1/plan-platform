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

export interface DrawerProps extends OverlayBaseProps {
  /** One quiet line under the title: status, owner, what this panel is about. */
  subtitle?: ReactNode;
}

/**
 * Side sheet (reference `.drawer-overlay > .drawer`); slides from the inline-end edge. The head and the actions stay
 * in place, only the content between them scrolls.
 */
export function Drawer(props: DrawerProps) {
  const {
    onClose,
    title,
    subtitle,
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
          <div className="drawer-head">
            <div className="drawer-title">
              <h2 className="h2" id={titleId}>
                {title}
              </h2>
              {subtitle ? <div className="drawer-sub">{subtitle}</div> : null}
            </div>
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
          <div className="drawer-body">{children}</div>
          {footer ? <div className="drawer-foot">{footer}</div> : null}
        </aside>
      </div>
    </Portal>
  );
}
