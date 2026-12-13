import type { ApproverSpec, DirectoryPort, MemberInfo, ResourceScope } from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOrNull = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v) ? v : null);

/**
 * The resource's workspace and project, read from the request data (`workspaceId`, `projectId`). The API
 * writes the resource hook's snapshot scope into the data at submission, over whatever the submitter sent,
 * so for a resource module with a hook this is trustworthy. Anything that is not a UUID is ignored.
 */
export function scopeFromData(data: Record<string, unknown>): ResourceScope {
  return {
    workspaceId: idOrNull(Object.hasOwn(data, 'workspaceId') ? data.workspaceId : null),
    projectId: idOrNull(Object.hasOwn(data, 'projectId') ? data.projectId : null),
  };
}

/**
 * Members who may never decide this request (conflict of interest beyond the submitter, e.g. the author of the
 * content), read from `data.excludedApproverIds`. Like the scope, the resource module writes it over whatever
 * the submitter sent. Anything that is not a UUID is ignored.
 */
export function excludedFromData(data: Record<string, unknown>): ReadonlySet<string> {
  const raw = Object.hasOwn(data, 'excludedApproverIds') ? data.excludedApproverIds : null;
  return new Set(Array.isArray(raw) ? raw.flatMap((v) => idOrNull(v) ?? []) : []);
}

/** Walks `level` steps up the reporting line. Cycle-safe; null when the line ends first. */
async function reportingLine(
  dir: DirectoryPort,
  start: MemberInfo,
  level: number,
): Promise<MemberInfo | null> {
  let current: MemberInfo = start;
  const seen = new Set<string>([start.id]);
  for (let i = 0; i < level; i++) {
    if (!current.reportsToId || seen.has(current.reportsToId)) return null;
    const next = await dir.getMember(current.reportsToId);
    if (!next) return null;
    seen.add(next.id);
    current = next;
  }
  return current;
}

/**
 * Resolves one approver spec to ACTIVE membership ids (sorted, deduplicated).
 * An empty result means "cannot be resolved" and triggers exception-owner routing.
 * `submitter` anchors the reporting line and the department.
 */
export async function resolveApproverSpec(
  spec: ApproverSpec,
  submitter: MemberInfo,
  dir: DirectoryPort,
  scope: ResourceScope = {},
  data: Record<string, unknown> = {},
): Promise<string[]> {
  switch (spec.type) {
    case 'person': {
      const member = await dir.getMember(spec.membershipId);
      return member?.active ? [member.id] : [];
    }
    case 'role':
      return [
        ...new Set(await dir.membersWithRole(spec.roleKey, submitter.departmentId, scope)),
      ].sort();
    case 'reporting_line': {
      const target = await reportingLine(dir, submitter, spec.level);
      return target?.active ? [target.id] : [];
    }
    case 'department_manager': {
      if (!submitter.departmentId) return [];
      const managerId = await dir.departmentManager(submitter.departmentId);
      if (!managerId) return [];
      const manager = await dir.getMember(managerId);
      return manager?.active ? [manager.id] : [];
    }
    case 'request_list': {
      const raw = Object.hasOwn(data, spec.field) ? data[spec.field] : null;
      const ids = Array.isArray(raw) ? [...new Set(raw.flatMap((v) => idOrNull(v) ?? []))] : [];
      const found = await Promise.all(ids.map((id) => dir.getMember(id)));
      return found.flatMap((m) => (m?.active ? [m.id] : [])).sort();
    }
  }
}
