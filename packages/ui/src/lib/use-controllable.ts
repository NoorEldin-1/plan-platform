'use client';

import { useCallback, useRef, useState } from 'react';

/** Controlled/uncontrolled state in one hook. */
export function useControllable<T>(
  value: T | undefined,
  defaultValue: T,
  onChange?: (v: T) => void,
) {
  const [inner, setInner] = useState(defaultValue);
  const controlled = value !== undefined;
  const current = controlled ? value : inner;
  const ref = useRef({ controlled, onChange });
  ref.current = { controlled, onChange };
  const set = useCallback((next: T) => {
    if (!ref.current.controlled) setInner(next);
    ref.current.onChange?.(next);
  }, []);
  return [current, set] as const;
}
