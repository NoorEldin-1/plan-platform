import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from '../lib/cx';

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  inset?: boolean;
  flat?: boolean;
  /** Heading level for the title (default h2). */
  headingLevel?: 2 | 3 | 4;
}

/** Reference `ui.card`: optional head (title, sub, actions) + body. */
export function Card({
  title,
  sub,
  actions,
  inset,
  flat,
  headingLevel = 2,
  className,
  children,
  ...rest
}: CardProps) {
  const H = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  return (
    <section className={cx('card', inset && 'inset', flat && 'flat', className)} {...rest}>
      {title || actions ? (
        <div className="card-head">
          <div>
            {title ? <H className="h3">{title}</H> : null}
            {sub ? <div className="sub">{sub}</div> : null}
          </div>
          {actions ? <div className="row">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}
