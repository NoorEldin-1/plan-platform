'use client';

import type { ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useControllable } from '../lib/use-controllable';

export interface SegmentedItem {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedProps {
  items: SegmentedItem[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  'aria-label'?: string;
  className?: string;
}

/** Reference `.seg`: pill group of toggle buttons (aria-pressed). */
export function Segmented({
  items,
  value,
  defaultValue,
  onChange,
  className,
  ...aria
}: SegmentedProps) {
  const [current, setCurrent] = useControllable<string>(
    value,
    defaultValue ?? items[0]?.value ?? '',
    onChange,
  );
  return (
    <div role="group" className={cx('seg', className)} {...aria}>
      {items.map((it) => (
        <button
          key={it.value}
          type="button"
          disabled={it.disabled}
          aria-pressed={it.value === current}
          onClick={() => setCurrent(it.value)}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}
