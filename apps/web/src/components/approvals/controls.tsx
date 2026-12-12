'use client';

import { useFieldControl } from '@plan/ui';
import type { ChangeEvent } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

/** Native select (always accessible, works with every input method) styled like the reference `.select`. */
export function NativeSelect({
  options,
  value,
  onChange,
  placeholder,
  disabled,
  invalid,
  id,
  className,
  testId,
  ...aria
}: {
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  className?: string;
  testId?: string;
  'aria-label'?: string;
}) {
  const field = useFieldControl();
  const isInvalid = invalid ?? field?.invalid ?? false;
  return (
    <select
      className={`select${className ? ` ${className}` : ''}`}
      id={id ?? field?.id}
      value={value}
      disabled={disabled ?? field?.disabled}
      aria-invalid={isInvalid || undefined}
      aria-describedby={field?.describedBy}
      data-testid={testId}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}
      {...aria}
    >
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
