import type { DirectoryPort, MemberInfo, ResourceScope } from './types.js';

/** In-memory {@link DirectoryPort} for tests of the engine and of modules built on it. */
export class InMemoryDirectory implements DirectoryPort {
  readonly members = new Map<string, MemberInfo>();
  /** roleKey -> member ids with an org-scope grant */
  readonly orgRoles = new Map<string, string[]>();
  /** `${roleKey}:${departmentId}` -> member ids with a department-scope grant */
  readonly deptRoles = new Map<string, string[]>();
  /** `${roleKey}:workspace:${id}` / `${roleKey}:project:${id}` -> member ids */
  readonly scopedRoles = new Map<string, string[]>();
  readonly managers = new Map<string, string>();

  addMember(
    id: string,
    options: { active?: boolean; departmentId?: string | null; reportsToId?: string | null } = {},
  ): this {
    this.members.set(id, {
      id,
      active: options.active ?? true,
      departmentId: options.departmentId ?? null,
      reportsToId: options.reportsToId ?? null,
    });
    return this;
  }

  setActive(id: string, active: boolean): this {
    const m = this.members.get(id);
    if (m) this.members.set(id, { ...m, active });
    return this;
  }

  grantOrgRole(roleKey: string, ...ids: string[]): this {
    this.orgRoles.set(roleKey, [...(this.orgRoles.get(roleKey) ?? []), ...ids]);
    return this;
  }

  grantDepartmentRole(roleKey: string, departmentId: string, ...ids: string[]): this {
    const key = `${roleKey}:${departmentId}`;
    this.deptRoles.set(key, [...(this.deptRoles.get(key) ?? []), ...ids]);
    return this;
  }

  grantWorkspaceRole(roleKey: string, workspaceId: string, ...ids: string[]): this {
    return this.grantScoped(`${roleKey}:workspace:${workspaceId}`, ids);
  }

  grantProjectRole(roleKey: string, projectId: string, ...ids: string[]): this {
    return this.grantScoped(`${roleKey}:project:${projectId}`, ids);
  }

  private grantScoped(key: string, ids: string[]): this {
    this.scopedRoles.set(key, [...(this.scopedRoles.get(key) ?? []), ...ids]);
    return this;
  }

  setManager(departmentId: string, id: string): this {
    this.managers.set(departmentId, id);
    return this;
  }

  getMember(id: string): Promise<MemberInfo | null> {
    return Promise.resolve(this.members.get(id) ?? null);
  }

  membersWithRole(
    roleKey: string,
    departmentId: string | null,
    scope: ResourceScope = {},
  ): Promise<string[]> {
    const ids = [
      ...(this.orgRoles.get(roleKey) ?? []),
      ...(departmentId ? (this.deptRoles.get(`${roleKey}:${departmentId}`) ?? []) : []),
      ...(scope.workspaceId
        ? (this.scopedRoles.get(`${roleKey}:workspace:${scope.workspaceId}`) ?? [])
        : []),
      ...(scope.projectId
        ? (this.scopedRoles.get(`${roleKey}:project:${scope.projectId}`) ?? [])
        : []),
    ];
    return Promise.resolve(ids.filter((id) => this.members.get(id)?.active));
  }

  departmentManager(departmentId: string): Promise<string | null> {
    return Promise.resolve(this.managers.get(departmentId) ?? null);
  }
}
