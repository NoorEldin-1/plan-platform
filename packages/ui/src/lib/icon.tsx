import type { SVGProps } from 'react';
import { iconPaths, type IconName } from './icon-paths';

export type { IconName };
export { iconPaths };

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
  /** Mirror in RTL (use for directional icons such as chevrons and arrows). */
  flip?: boolean;
}

/** Lucide-style 24px stroke icon, identical output to the reference `Plane.icon()`. */
export function Icon({ name, size = 18, flip, className, ...rest }: IconProps) {
  const classes = [flip ? 'flip' : '', className ?? ''].filter(Boolean).join(' ') || undefined;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={classes}
      dangerouslySetInnerHTML={{ __html: iconPaths[name] ?? iconPaths.info }}
      {...rest}
    />
  );
}
