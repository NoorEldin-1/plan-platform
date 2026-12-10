'use client';

import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useControllable } from '../lib/use-controllable';

export interface TabItem {
  id: string;
  label: ReactNode;
  content: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  items: TabItem[];
  value?: string;
  defaultValue?: string;
  onChange?: (id: string) => void;
  'aria-label'?: string;
  className?: string;
}

/** Reference `.tabs`: WAI-ARIA tabs with automatic activation, roving tabindex, RTL-aware arrows. */
export function Tabs({ items, value, defaultValue, onChange, className, ...aria }: TabsProps) {
  const uid = useId().replace(/:/g, '');
  const [current, setCurrent] = useControllable<string>(
    value,
    defaultValue ?? items[0]?.id ?? '',
    onChange,
  );
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = items.filter((i) => !i.disabled);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const rtl =
      getComputedStyle(e.currentTarget).direction === 'rtl' ||
      document.documentElement.dir === 'rtl';
    const idx = enabled.findIndex((i) => i.id === current);
    let next: number;
    if (e.key === 'ArrowRight') next = idx + (rtl ? -1 : 1);
    else if (e.key === 'ArrowLeft') next = idx + (rtl ? 1 : -1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = enabled.length - 1;
    else return;
    e.preventDefault();
    const target = enabled[(next + enabled.length) % enabled.length];
    if (!target) return;
    setCurrent(target.id);
    refs.current.get(target.id)?.focus();
  };

  const active = items.find((i) => i.id === current);
  return (
    <div className={className}>
      <div role="tablist" className="tabs" onKeyDown={onKeyDown} {...aria}>
        {items.map((it) => {
          const selected = it.id === current;
          return (
            <button
              key={it.id}
              ref={(el) => {
                if (el) refs.current.set(it.id, el);
                else refs.current.delete(it.id);
              }}
              type="button"
              role="tab"
              id={`${uid}-tab-${it.id}`}
              className={cx('tab')}
              aria-selected={selected}
              aria-controls={`${uid}-panel-${it.id}`}
              tabIndex={selected ? 0 : -1}
              disabled={it.disabled}
              onClick={() => setCurrent(it.id)}
            >
              {it.label}
            </button>
          );
        })}
      </div>
      {active ? (
        <div
          role="tabpanel"
          id={`${uid}-panel-${active.id}`}
          aria-labelledby={`${uid}-tab-${active.id}`}
          tabIndex={0}
        >
          {active.content}
        </div>
      ) : null}
    </div>
  );
}
