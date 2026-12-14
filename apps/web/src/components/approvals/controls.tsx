'use client';

import { Select } from '../controls';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

/** Design-system select wired for controlled forms. `placeholder` adds an empty-valued first option. */
export function FormSelect({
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
  return (
    <Select
      options={options}
      value={value}
      onChange={onChange}
      emptyOption={placeholder}
      disabled={disabled}
      invalid={invalid}
      id={id}
      className={className}
      testId={testId}
      aria-label={aria['aria-label']}
    />
  );
}
