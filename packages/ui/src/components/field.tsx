'use client';

import {
  createContext,
  forwardRef,
  useContext,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { cx } from '../lib/cx';
import { Icon } from '../lib/icon';

interface FieldContextValue {
  id: string;
  labelId: string;
  describedBy?: string;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** Accessibility wiring that Field hands to its control (id, aria-invalid, aria-describedby ...). */
export function useFieldControl() {
  return useContext(FieldContext);
}

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  /** Override the generated control id. */
  id?: string;
  className?: string;
  children: ReactNode;
}

/** Reference `ui.field`: label + control + hint/error. The control reads wiring through context. */
export function Field({
  label,
  hint,
  error,
  required,
  disabled,
  id,
  className,
  children,
}: FieldProps) {
  const auto = useId();
  const base = id ?? `f${auto.replace(/:/g, '')}`;
  const msgId = error ? `${base}-err` : hint ? `${base}-hint` : undefined;
  const ctx: FieldContextValue = {
    id: base,
    labelId: `${base}-label`,
    describedBy: msgId,
    invalid: Boolean(error),
    required: Boolean(required),
    disabled: Boolean(disabled),
  };
  return (
    <FieldContext.Provider value={ctx}>
      <div className={cx('field', className)}>
        <label className="label" id={ctx.labelId} htmlFor={base}>
          {label}
          {required ? (
            <>
              {' '}
              <span className="req" aria-hidden="true">
                *
              </span>
            </>
          ) : null}
        </label>
        {children}
        {error ? (
          <div className="error-text" id={`${base}-err`}>
            <Icon name="alert" size={12} />
            <span>{error}</span>
          </div>
        ) : hint ? (
          <div className="hint" id={`${base}-hint`}>
            {hint}
          </div>
        ) : null}
      </div>
    </FieldContext.Provider>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { invalid, className, id, 'aria-describedby': describedBy, required, disabled, ...rest },
  ref,
) {
  const f = useFieldControl();
  const isInvalid = invalid ?? f?.invalid ?? false;
  const desc = [describedBy, f?.describedBy].filter(Boolean).join(' ') || undefined;
  return (
    <input
      ref={ref}
      id={id ?? f?.id}
      className={cx('input', className)}
      aria-invalid={isInvalid || undefined}
      aria-describedby={desc}
      required={required ?? f?.required}
      disabled={disabled ?? f?.disabled}
      {...rest}
    />
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { invalid, className, id, 'aria-describedby': describedBy, required, disabled, ...rest },
  ref,
) {
  const f = useFieldControl();
  const isInvalid = invalid ?? f?.invalid ?? false;
  const desc = [describedBy, f?.describedBy].filter(Boolean).join(' ') || undefined;
  return (
    <textarea
      ref={ref}
      id={id ?? f?.id}
      className={cx('textarea', className)}
      aria-invalid={isInvalid || undefined}
      aria-describedby={desc}
      required={required ?? f?.required}
      disabled={disabled ?? f?.disabled}
      {...rest}
    />
  );
});
