'use client';

import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { cx } from '../lib/cx';
import { Icon } from '../lib/icon';
import { useControllable } from '../lib/use-controllable';

const CHECK_SVG = (
  <svg
    viewBox="0 0 16 16"
    width="12"
    height="12"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path className="x-ck" d="M3.5 8.5 6.6 11.5 12.5 4.8" />
    <path className="x-dash" d="M4 8h8" />
  </svg>
);

interface ToggleBase extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> {
  label: ReactNode;
  invalid?: boolean;
  error?: ReactNode;
}

function ErrorLine({ id, error }: { id: string; error: ReactNode }) {
  return (
    <div className="error-text x-err" id={id}>
      <Icon name="alert" size={12} />
      <span>{error}</span>
    </div>
  );
}

export interface CheckboxProps extends ToggleBase {
  indeterminate?: boolean;
}

/** Reference `.x-check`: native checkbox in a label, styled box, optional indeterminate state. */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, indeterminate, invalid, error, disabled, className, ...rest },
  ref,
) {
  const inner = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inner.current as HTMLInputElement);
  const errId = useId().replace(/:/g, '') + '-err';
  useEffect(() => {
    if (inner.current) inner.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);
  const isInvalid = invalid || Boolean(error);
  return (
    <>
      <label
        className={cx(
          'x-tog x-check',
          disabled && 'is-disabled',
          isInvalid && 'is-invalid',
          className,
        )}
      >
        <input
          ref={inner}
          type="checkbox"
          disabled={disabled}
          aria-invalid={isInvalid || undefined}
          aria-describedby={error ? errId : undefined}
          {...rest}
        />
        <span className="x-box" aria-hidden="true">
          {CHECK_SVG}
        </span>
        <span>{label}</span>
      </label>
      {error ? <ErrorLine id={errId} error={error} /> : null}
    </>
  );
});

export type SwitchProps = ToggleBase;

/** Reference `.x-switch`: a checkbox exposed as role="switch". */
export const Switch = forwardRef<HTMLInputElement, SwitchProps>(function Switch(
  { label, invalid, error, disabled, className, ...rest },
  ref,
) {
  const errId = useId().replace(/:/g, '') + '-err';
  const isInvalid = invalid || Boolean(error);
  return (
    <>
      <label
        className={cx(
          'x-tog x-switch',
          disabled && 'is-disabled',
          isInvalid && 'is-invalid',
          className,
        )}
      >
        <input
          ref={ref}
          type="checkbox"
          role="switch"
          disabled={disabled}
          aria-invalid={isInvalid || undefined}
          aria-describedby={error ? errId : undefined}
          {...rest}
        />
        <span className="x-track" aria-hidden="true">
          <span className="x-thumb" />
        </span>
        <span>{label}</span>
      </label>
      {error ? <ErrorLine id={errId} error={error} /> : null}
    </>
  );
});

interface RadioGroupCtx {
  name: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}
const RadioCtx = createContext<RadioGroupCtx | null>(null);

export interface RadioGroupProps {
  name?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  orientation?: 'vertical' | 'horizontal';
  className?: string;
  children: ReactNode;
}

export function RadioGroup({
  name,
  value,
  defaultValue = '',
  onChange,
  disabled,
  orientation = 'vertical',
  className,
  children,
  ...aria
}: RadioGroupProps) {
  const auto = useId().replace(/:/g, '');
  const [current, setCurrent] = useControllable<string>(value, defaultValue, onChange);
  return (
    <RadioCtx.Provider
      value={{ name: name ?? `rg${auto}`, value: current, onChange: setCurrent, disabled }}
    >
      <div
        role="radiogroup"
        className={cx('col', className)}
        style={
          orientation === 'horizontal'
            ? { flexDirection: 'row', flexWrap: 'wrap', gap: 16 }
            : undefined
        }
        {...aria}
      >
        {children}
      </div>
    </RadioCtx.Provider>
  );
}

export interface RadioProps extends Omit<ToggleBase, 'checked' | 'defaultChecked' | 'name'> {
  value: string;
}

/** Reference `.x-radio`. Must be used inside RadioGroup (native radios give arrow-key navigation). */
export const Radio = forwardRef<HTMLInputElement, RadioProps>(function Radio(
  { label, value, disabled, invalid, error, className, onChange, ...rest },
  ref,
) {
  const g = useContext(RadioCtx);
  if (!g) throw new Error('<Radio> must be rendered inside <RadioGroup>');
  const off = disabled || g.disabled;
  const errId = useId().replace(/:/g, '') + '-err';
  const isInvalid = invalid || Boolean(error);
  return (
    <>
      <label
        className={cx('x-tog x-radio', off && 'is-disabled', isInvalid && 'is-invalid', className)}
      >
        <input
          ref={ref}
          type="radio"
          name={g.name}
          value={value}
          checked={g.value === value}
          disabled={off}
          aria-invalid={isInvalid || undefined}
          aria-describedby={error ? errId : undefined}
          onChange={(e) => {
            g.onChange(value);
            onChange?.(e);
          }}
          {...rest}
        />
        <span className="x-dot" aria-hidden="true" />
        <span>{label}</span>
      </label>
      {error ? <ErrorLine id={errId} error={error} /> : null}
    </>
  );
});
