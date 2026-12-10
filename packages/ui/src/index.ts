export const packageName = '@plan/ui' as const;

export * from './components';
export { Icon, iconPaths } from './lib/icon';
export type { IconName, IconProps } from './lib/icon';
export { cx } from './lib/cx';
export { Portal } from './lib/portal';
export { useControllable } from './lib/use-controllable';
export { prefersReducedMotion, usePresence } from './lib/motion';
