'use client';

import type { SelectHTMLAttributes } from 'react';
import { useFieldControl } from '@plan/ui';

/** A native `<select class="select">` wired to the surrounding `Field` (label, hint, invalid state). */
export function NativeSelect({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  const f = useFieldControl();
  return (
    <select
      id={f?.id}
      className={`select${className ? ` ${className}` : ''}`}
      aria-invalid={f?.invalid || undefined}
      aria-describedby={f?.describedBy}
      required={f?.required}
      disabled={f?.disabled}
      {...rest}
    />
  );
}
