type T = { has(key: string): boolean; (key: string): string };

/** System roles are translated by key (their stored names are English); custom roles keep their own name. */
export function roleLabel(t: T, role: { key: string; name: string; isSystem?: boolean }): string {
  const key = `systemNames.${role.key}`;
  return role.isSystem !== false && t.has(key) ? t(key) : role.name;
}

/** `member.read` -> `member` (the permission group). */
export const permissionGroup = (key: string): string => key.split('.')[0] ?? key;
