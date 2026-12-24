import type { ReactNode } from 'react';
import { Icon, type IconName } from '@plan/ui';

/** A line of context inside a side panel: why something is locked, who sent it back, who finished it. */
export function Note({
  icon,
  tone,
  testId,
  children,
}: {
  icon: IconName;
  tone?: 'warn';
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div className="rq-note" data-tone={tone}>
      <Icon name={icon} size={16} />
      <p role="status" data-testid={testId}>
        {children}
      </p>
    </div>
  );
}

/** A section title with how many of its items are finished. */
export function SectionHead({
  title,
  done,
  total,
}: {
  title: string;
  done: number;
  total: number;
}) {
  return (
    <div className="rq-head">
      <h3>{title}</h3>
      <span>
        {done}/{total}
      </span>
    </div>
  );
}
