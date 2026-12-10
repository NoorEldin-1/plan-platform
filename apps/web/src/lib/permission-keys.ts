/**
 * The UI (nav, route guards, dashboard) asks for coarse permission keys that predate the permission
 * catalog of record in `@plan/permissions`. This maps the engine's effective permissions of the active
 * organization to those UI keys. It only ever SHAPES the UI: the API re-checks everything.
 *
 * Every engine permission is passed through unchanged, plus these aliases:
 */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  'org.read': ['member.read', 'org.manage', 'admin.settings'],
  'org.settings': ['org.manage', 'admin.settings'],
  'studio.read': ['social.read'],
  'time.log': ['timesheet.log'],
  'project.manage': ['project.update', 'project.manage_members', 'project.archive'],
  'brand.manage': ['social.manage_brand'],
  'campaign.manage': ['social.manage_campaign'],
  'content.create': ['social.create_content'],
  'content.approve': ['approval.decide'],
  'portal.read': ['client.portal_access'],
  'portal.decide': ['client.portal_access'],
};

/** Client / guest memberships only ever get the portal, whatever the engine says about shared projects. */
const CLIENT_UI_PERMISSIONS = ['portal.decide', 'portal.read'] as const;

export function toUiPermissions(
  enginePermissions: readonly string[],
  options: { membershipType?: 'internal' | 'client' } = {},
): string[] {
  if (options.membershipType === 'client') {
    return enginePermissions.includes('client.portal_access') ? [...CLIENT_UI_PERMISSIONS] : [];
  }
  const granted = new Set(enginePermissions);
  const out = new Set(granted);
  for (const [alias, sources] of Object.entries(ALIASES)) {
    if (sources.some((s) => granted.has(s))) out.add(alias);
  }
  return [...out].sort();
}
