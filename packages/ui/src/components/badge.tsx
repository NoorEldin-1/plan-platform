import type { HTMLAttributes } from 'react';
import { cx } from '../lib/cx';

export type BadgeTone = 'gray' | 'blue' | 'green' | 'amber' | 'red' | 'violet' | 'teal' | 'dark';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  dot?: boolean;
}

export function Badge({ tone = 'gray', dot, className, children, ...rest }: BadgeProps) {
  return (
    <span className={cx('badge', tone !== 'gray' && `b-${tone}`, className)} {...rest}>
      {dot ? <span className="dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
