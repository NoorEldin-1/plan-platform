import type { CSSProperties, HTMLAttributes } from 'react';
import { cx } from '../lib/cx';

export interface AvatarProps extends HTMLAttributes<HTMLSpanElement> {
  /** Full name, used for the accessible label. */
  name: string;
  initials?: string;
  color?: string;
  size?: 'sm' | 'md' | 'lg';
  /** Hide from assistive tech when the name is already announced next to the avatar. */
  decorative?: boolean;
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    (parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')
  ).toUpperCase();
}

export function Avatar({
  name,
  initials,
  color = '#111111',
  size = 'md',
  decorative,
  className,
  style,
  ...rest
}: AvatarProps) {
  const merged: CSSProperties = { background: color, ...style };
  return (
    <span
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': name, title: name })}
      className={cx('avatar', size !== 'md' && size, className)}
      style={merged}
      {...rest}
    >
      {initials ?? initialsOf(name)}
    </span>
  );
}

export interface AvatarGroupProps {
  people: Pick<AvatarProps, 'name' | 'initials' | 'color'>[];
  size?: 'sm' | 'md' | 'lg';
  max?: number;
}

export function AvatarGroup({ people, size = 'sm', max = 3 }: AvatarGroupProps) {
  const shown = people.slice(0, max);
  const extra = people.length - shown.length;
  return (
    <span className="avatars" role="group" aria-label={people.map((p) => p.name).join(', ')}>
      {shown.map((p) => (
        <Avatar key={p.name} size={size} {...p} />
      ))}
      {extra > 0 ? (
        <span
          className={cx('avatar', size !== 'md' && size)}
          style={{ background: 'var(--surface-3)', color: 'var(--ink)' }}
        >
          +{extra}
        </span>
      ) : null}
    </span>
  );
}
