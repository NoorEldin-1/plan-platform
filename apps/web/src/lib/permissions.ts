/**
 * Permission matching for the UI. The authoritative engine is `packages/permissions` (task 1.8);
 * the web app only uses the result of the server's decision to shape navigation and route guards.
 */
export type PermissionRequirement = string | readonly string[] | undefined;

function matches(granted: string, required: string): boolean {
  if (granted === '*' || granted === required) return true;
  if (granted.endsWith('.*')) return required.startsWith(granted.slice(0, -1));
  return false;
}

/** True when no permission is required, or when ANY of the required permissions is granted. */
export function hasPermission(
  granted: readonly string[],
  required: PermissionRequirement,
): boolean {
  if (required === undefined) return true;
  const list = typeof required === 'string' ? [required] : required;
  if (list.length === 0) return true;
  return list.some((r) => granted.some((g) => matches(g, r)));
}
