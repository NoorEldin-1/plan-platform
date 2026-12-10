import type { HTMLAttributes } from 'react';
import { cx } from '../lib/cx';

export interface ProgressProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** 0..1 */
  value: number;
  brand?: boolean;
  label?: string;
}

export function Progress({ value, brand, label, className, ...rest }: ProgressProps) {
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(clamped * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className={cx('progress', brand && 'brand', className)}
      {...rest}
    >
      <span style={{ width: `${clamped * 100}%` }} />
    </div>
  );
}
