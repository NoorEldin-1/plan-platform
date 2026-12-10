import type { CSSProperties, ReactNode } from 'react';
import { cx } from '../lib/cx';
import { Icon, type IconName } from '../lib/icon';
import { Button } from './button';

export function Skeleton({
  width = '100%',
  height = 14,
  className,
  style,
}: {
  width?: string | number;
  height?: string | number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      className={cx('skeleton', className)}
      style={{ width, height, ...style }}
      aria-hidden="true"
    />
  );
}

/** Reference `ui.loading`: stacked skeleton lines. */
export function LoadingState({ rows = 4, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div className="col" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} width={`${90 - i * 12}%`} />
      ))}
    </div>
  );
}

export interface StateProps {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: IconName;
  className?: string;
}

function StateBase({
  title,
  description,
  action,
  icon,
  tone,
  role,
  className,
}: StateProps & { tone?: string; role?: 'alert' }) {
  return (
    <div className={cx('state', className)} role={role}>
      <div className="ico" style={tone ? { color: `var(--${tone})` } : undefined}>
        <Icon name={icon ?? 'inbox'} size={24} />
      </div>
      <h3>{title}</h3>
      {description ? <div>{description}</div> : null}
      {action}
    </div>
  );
}

export function EmptyState({ icon = 'inbox', ...rest }: StateProps) {
  return <StateBase icon={icon} {...rest} />;
}

export interface ErrorStateProps extends Omit<StateProps, 'icon'> {
  onRetry?: () => void;
  retryLabel?: string;
}

export function ErrorState({
  title = 'Something went wrong',
  description,
  onRetry,
  retryLabel = 'Retry',
  action,
  className,
}: ErrorStateProps) {
  return (
    <StateBase
      icon="alert"
      tone="red"
      role="alert"
      title={title}
      description={description}
      className={className}
      action={
        action ??
        (onRetry ? (
          <Button size="sm" icon="refresh" onClick={onRetry}>
            {retryLabel}
          </Button>
        ) : null)
      }
    />
  );
}

export function NoAccessState({
  title = "You don't have access",
  description = 'Ask an owner to grant the required permission.',
  action,
  className,
}: Partial<Omit<StateProps, 'icon'>>) {
  return (
    <StateBase
      icon="lock"
      title={title}
      description={description}
      action={action}
      className={className}
    />
  );
}
