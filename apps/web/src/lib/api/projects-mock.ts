/**
 * DEV TOOLS ONLY (see lib/dev-tools.ts): an in-memory implementation of {@link ProjectsApi} that follows the real
 * API's rules (shared lifecycle from @plan/validation, delivery gates, archive read-only, unique codes, stale
 * versions) so the screens can be E2E-tested without the API. `projects.server.ts` loads it only for the mock session.
 */
import {
  BUILTIN_TEMPLATES,
  availableTransitions,
  canTransition,
  deliveryBlockers,
  expandTemplate,
  permissionForTransition,
  type ProjectMemberRole,
} from '@plan/validation';
import { OrgApiError, type Page } from './org';
import { createMockOrgApi } from './org-mock';
import type {
  CreateProjectBody,
  Project,
  ProjectDeliverable,
  ProjectDetail,
  ProjectListQuery,
  ProjectMember,
  ProjectMilestone,
  ProjectPhase,
  ProjectStatus,
  ProjectTemplate,
  ProjectsApi,
} from './projects';

interface Rec {
  p: Omit<Project, 'owner' | 'memberCount' | 'capabilities' | 'transitions' | 'readOnly'> & {
    ownerMembershipId: string;
  };
  members: { membershipId: string; role: ProjectMemberRole; addedAt: string }[];
  phases: ProjectPhase[];
  milestones: Omit<ProjectMilestone, 'overdue'>[];
  deliverables: ProjectDeliverable[];
}
interface Store {
  projects: Rec[];
  seq: number;
}

const STORES = Symbol.for('plan:mock-projects-store');
const registry = (): Map<string, Store> => {
  const g = globalThis as unknown as Record<symbol, Map<string, Store> | undefined>;
  return (g[STORES] ??= new Map());
};
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n + 500000).padStart(12, '0')}`;
const M = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TODAY = '2026-12-12';

const err = (status: number, code: string, message: string, details?: unknown): never => {
  throw new OrgApiError(status, code, message, details);
};

function seed(): Store {
  const st: Store = { projects: [], seq: 1 };
  const mk = (
    i: number,
    code: string,
    title: string,
    titleAr: string,
    status: ProjectStatus,
    owner: number,
    dept: string | null,
    start: string,
    target: string,
    visibility: 'members' | 'org' = 'members',
  ): Rec => ({
    p: {
      id: uuid(i),
      code,
      title,
      titleAr,
      status,
      visibility,
      version: 1,
      ownerMembershipId: M(owner),
      workspaceId: null,
      departmentId: dept,
      clientReference: null,
      objective: 'Ship it well.',
      scope: null,
      startDate: start,
      targetDate: target,
      budget: null,
      currency: null,
      createdFromTemplate: null,
      archivedAt: status === 'archived' ? '2026-12-01T09:00:00.000Z' : null,
      createdAt: `2026-11-0${i}T09:00:00.000Z`,
      updatedAt: `2026-11-0${i}T09:00:00.000Z`,
    },
    members: [{ membershipId: M(owner), role: 'manager', addedAt: '2026-11-01T09:00:00.000Z' }],
    phases: [],
    milestones: [],
    deliverables: [],
  });
  const web = mk(
    1,
    'WEB',
    'Website redesign',
    'إعادة تصميم الموقع',
    'active',
    302,
    M(201),
    '2026-12-01',
    '2027-03-31',
    'org',
  );
  web.members.push({
    membershipId: M(303),
    role: 'contributor',
    addedAt: '2026-11-02T09:00:00.000Z',
  });
  web.phases = [
    { id: uuid(11), name: 'Design', nameAr: 'التصميم', position: 0 },
    { id: uuid(12), name: 'Build', nameAr: 'البناء', position: 1 },
  ];
  web.milestones = [
    {
      id: uuid(21),
      name: 'Design approved',
      nameAr: 'اعتماد التصميم',
      phaseId: uuid(11),
      dueDate: '2026-12-05',
      status: 'open',
      achievedAt: null,
    },
    {
      id: uuid(22),
      name: 'Public launch',
      nameAr: 'الإطلاق العام',
      phaseId: uuid(12),
      dueDate: '2027-03-31',
      status: 'open',
      achievedAt: null,
    },
  ];
  web.deliverables = [
    {
      id: uuid(31),
      name: 'Final design package',
      nameAr: 'حزمة التصميم النهائية',
      milestoneId: uuid(21),
      required: true,
      status: 'pending',
      dueDate: null,
      completedAt: null,
    },
    {
      id: uuid(32),
      name: 'Style guide',
      nameAr: 'دليل الأسلوب',
      milestoneId: null,
      required: false,
      status: 'pending',
      dueDate: null,
      completedAt: null,
    },
  ];
  const camp = mk(
    2,
    'CMP',
    'Spring campaign',
    'حملة الربيع',
    'draft',
    305,
    M(202),
    '2027-02-01',
    '2027-04-30',
  );
  const old = mk(
    3,
    'OLD',
    'Legacy migration',
    'ترحيل النظام القديم',
    'archived',
    302,
    M(201),
    '2026-01-05',
    '2026-09-30',
  );
  st.projects.push(web, camp, old);
  st.seq = 1000;
  return st;
}

const match = (q: string | undefined, ...f: string[]) =>
  !q || f.some((x) => x.toLowerCase().includes(q.toLowerCase()));

export function createMockProjectsApi(orgKey: string, permissions: readonly string[]): ProjectsApi {
  const reg = registry();
  let s = reg.get(orgKey);
  if (!s) reg.set(orgKey, (s = seed()));
  const st = s;
  const can = (k: string) => permissions.includes('*') || permissions.includes(k);
  const orgApi = createMockOrgApi(orgKey);
  const now = () => new Date().toISOString();

  async function people() {
    const page = await orgApi.listMembers({ limit: 100 });
    return new Map(page.items.map((m) => [m.id, m]));
  }
  const find = (id: string): Rec =>
    st.projects.find((r) => r.p.id === id) ?? err(404, 'NOT_FOUND', 'Project not found');

  function caps(r: Rec) {
    const live = r.p.status !== 'archived';
    return {
      update: live && can('project.update'),
      archive: can('project.archive'),
      deliver: live && can('project.deliver'),
      manageMembers: live && can('project.manage_members'),
      deleteFiles: live && can('file.delete'),
    };
  }
  function allowed(r: Rec): ProjectStatus[] {
    return availableTransitions(r.p.status).filter((to) => {
      const perm = permissionForTransition(r.p.status, to);
      return can(perm);
    });
  }
  async function toProject(r: Rec): Promise<Project> {
    const ppl = await people();
    const o = ppl.get(r.p.ownerMembershipId);
    const { ownerMembershipId, ...rest } = r.p;
    return {
      ...rest,
      readOnly: r.p.status === 'archived',
      owner: {
        membershipId: ownerMembershipId,
        userId: o?.userId ?? ownerMembershipId,
        displayName: o?.displayName ?? 'Unknown',
        email: o?.email ?? '',
      },
      memberCount: r.members.length,
      capabilities: caps(r),
      transitions: allowed(r),
    };
  }
  async function toDetail(r: Rec): Promise<ProjectDetail> {
    const base = await toProject(r);
    const ppl = await people();
    const members: ProjectMember[] = r.members.map((m) => ({
      membershipId: m.membershipId,
      userId: ppl.get(m.membershipId)?.userId ?? m.membershipId,
      displayName: ppl.get(m.membershipId)?.displayName ?? 'Unknown',
      email: ppl.get(m.membershipId)?.email ?? '',
      role: m.role,
      isOwner: m.membershipId === r.p.ownerMembershipId,
      addedAt: m.addedAt,
    }));
    const milestones = r.milestones.map((m) => ({
      ...m,
      overdue: m.status === 'open' && m.dueDate < TODAY,
    }));
    const req = r.deliverables.filter((d) => d.required);
    return {
      ...base,
      members,
      phases: [...r.phases].sort((a, b) => a.position - b.position),
      milestones: milestones.sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
      deliverables: r.deliverables,
      summary: {
        milestonesTotal: milestones.length,
        milestonesAchieved: milestones.filter((m) => m.status === 'achieved').length,
        milestonesOverdue: milestones.filter((m) => m.overdue).length,
        deliverablesRequired: req.length,
        deliverablesRequiredDone: req.filter((d) => d.status === 'done').length,
      },
      progress: { completed: 0, eligible: 0, ratio: null },
      procedure: null,
      deliveryBlockers: deliveryBlockers({
        requiredPending: req.filter((d) => d.status !== 'done').length,
        optionalPending: r.deliverables.filter((d) => !d.required && d.status !== 'done').length,
      }),
    };
  }
  const writable = (r: Rec) => {
    if (r.p.status === 'archived')
      err(409, 'PROJECT_ARCHIVED', 'The project is archived and read-only');
  };

  return {
    async listProjects(q: ProjectListQuery = {}): Promise<Page<Project>> {
      if (!can('project.read')) err(403, 'FORBIDDEN', 'Forbidden');
      let rows = st.projects.filter((r) => match(q.q, r.p.title, r.p.code, r.p.titleAr ?? ''));
      if (q.status && q.status !== 'all') rows = rows.filter((r) => r.p.status === q.status);
      else if (!q.status) rows = rows.filter((r) => r.p.status !== 'archived');
      if (q.ownerMembershipId)
        rows = rows.filter((r) => r.p.ownerMembershipId === q.ownerMembershipId);
      if (q.departmentId) rows = rows.filter((r) => r.p.departmentId === q.departmentId);
      rows = [...rows].sort(
        (a, b) => b.p.createdAt.localeCompare(a.p.createdAt) || a.p.id.localeCompare(b.p.id),
      );
      const start = q.cursor ? rows.findIndex((r) => r.p.id === q.cursor) + 1 : 0;
      const limit = q.limit ?? 25;
      const slice = rows.slice(start, start + limit);
      return {
        items: await Promise.all(slice.map(toProject)),
        nextCursor:
          start + limit < rows.length && slice.length ? slice[slice.length - 1]!.p.id : null,
      };
    },
    async getProject(id) {
      if (!can('project.read')) err(403, 'FORBIDDEN', 'Forbidden');
      return toDetail(find(id));
    },
    async createProject(b: CreateProjectBody) {
      if (!can('project.create')) err(403, 'FORBIDDEN', 'Forbidden');
      const code = b.code.toUpperCase();
      if (st.projects.some((r) => r.p.code === code))
        err(409, 'PROJECT_CODE_TAKEN', 'That project code is already used');
      if (b.targetDate < b.startDate)
        err(422, 'VALIDATION_FAILED', 'Invalid', { fields: { targetDate: ['before_start'] } });
      const ppl = await people();
      if (!ppl.has(b.ownerMembershipId))
        err(422, 'REFERENCE_INVALID', 'Owner is not a member', { field: 'ownerMembershipId' });
      const id = uuid(++st.seq);
      const tpl = b.templateKey
        ? BUILTIN_TEMPLATES.find((t) => t.key === b.templateKey)
        : undefined;
      if (b.templateKey && !tpl) err(404, 'NOT_FOUND', 'Template not found');
      const plan = tpl
        ? expandTemplate(tpl.definition, b.startDate, b.targetDate)
        : {
            phases: b.phases ?? [],
            milestones: b.milestones ?? [],
            deliverables: b.deliverables ?? [],
          };
      const t = now();
      const phases: ProjectPhase[] = plan.phases.map((p, i) => ({
        id: uuid(++st.seq),
        name: p.name,
        nameAr: p.nameAr ?? null,
        position: i,
      }));
      const rec: Rec = {
        p: {
          id,
          code,
          title: b.title,
          titleAr: b.titleAr ?? null,
          status: 'draft',
          visibility: b.visibility ?? 'members',
          version: 1,
          ownerMembershipId: b.ownerMembershipId,
          workspaceId: b.workspaceId ?? null,
          departmentId: b.departmentId ?? null,
          clientReference: b.clientReference ?? null,
          objective: b.objective ?? null,
          scope: b.scope ?? null,
          startDate: b.startDate,
          targetDate: b.targetDate,
          budget: b.budget ?? null,
          currency: b.currency ?? null,
          createdFromTemplate: tpl?.key ?? null,
          archivedAt: null,
          createdAt: t,
          updatedAt: t,
        },
        members: [
          { membershipId: b.ownerMembershipId, role: 'manager', addedAt: t },
          ...(b.members ?? [])
            .filter((m) => m.membershipId !== b.ownerMembershipId)
            .map((m) => ({ membershipId: m.membershipId, role: m.role, addedAt: t })),
        ],
        phases,
        milestones: plan.milestones.map((m) => ({
          id: uuid(++st.seq),
          name: m.name,
          nameAr: m.nameAr ?? null,
          phaseId: m.phaseIndex !== undefined ? (phases[m.phaseIndex]?.id ?? null) : null,
          dueDate: m.dueDate,
          status: 'open' as const,
          achievedAt: null,
        })),
        deliverables: plan.deliverables.map((d) => ({
          id: uuid(++st.seq),
          name: d.name,
          nameAr: d.nameAr ?? null,
          milestoneId: null,
          required: d.required,
          status: 'pending' as const,
          dueDate: null,
          completedAt: null,
        })),
      };
      st.projects.push(rec);
      return toDetail(rec);
    },
    async transitionProject(id, input) {
      const r = find(id);
      if (!can('project.read')) err(403, 'FORBIDDEN', 'Forbidden');
      if (!can(permissionForTransition(r.p.status, input.to))) err(403, 'FORBIDDEN', 'Forbidden');
      if (input.expectedVersion !== undefined && input.expectedVersion !== r.p.version)
        err(409, 'STALE_VERSION', 'Changed by someone else; reload and retry');
      if (!canTransition(r.p.status, input.to))
        err(409, 'ILLEGAL_TRANSITION', 'That status change is not allowed');
      if (input.to === 'delivered') {
        const pending = r.deliverables.filter((d) => d.required && d.status !== 'done').length;
        const blockers = deliveryBlockers({ requiredPending: pending, optionalPending: 0 });
        if (blockers.length)
          err(422, 'DELIVERY_GATES_NOT_MET', 'Delivery gates are not met', { blockers });
      }
      r.p.status = input.to;
      r.p.archivedAt = input.to === 'archived' ? now() : null;
      r.p.version += 1;
      r.p.updatedAt = now();
      return toDetail(r);
    },
    async updateMilestone(pid, mid, input) {
      const r = find(pid);
      if (!can('project.update')) err(403, 'FORBIDDEN', 'Forbidden');
      writable(r);
      const m =
        r.milestones.find((x) => x.id === mid) ?? err(404, 'NOT_FOUND', 'Milestone not found');
      m.status = input.status;
      m.achievedAt = input.status === 'achieved' ? now() : null;
      return { ...m, overdue: m.status === 'open' && m.dueDate < TODAY };
    },
    async updateDeliverable(pid, did, input) {
      const r = find(pid);
      if (!can('project.update')) err(403, 'FORBIDDEN', 'Forbidden');
      writable(r);
      const d =
        r.deliverables.find((x) => x.id === did) ?? err(404, 'NOT_FOUND', 'Deliverable not found');
      d.status = input.status;
      d.completedAt = input.status === 'done' ? now() : null;
      return d;
    },
    async createDeliverable(pid, input) {
      if (!can('project.update')) err(403, 'FORBIDDEN', 'Forbidden');
      const r = find(pid);
      writable(r);
      const d: ProjectDeliverable = {
        id: uuid(++st.seq),
        name: input.name,
        nameAr: input.nameAr ?? null,
        milestoneId: null,
        required: input.required,
        status: 'pending',
        dueDate: null,
        completedAt: null,
      };
      r.deliverables.push(d);
      return d;
    },
    async updateProject(pid, input) {
      if (!can('project.update')) err(403, 'FORBIDDEN', 'Forbidden');
      const r = find(pid);
      writable(r);
      if (input.expectedVersion !== undefined && input.expectedVersion !== r.p.version)
        err(409, 'STALE_VERSION', 'Changed by someone else; reload and retry');
      const startDate = input.startDate ?? r.p.startDate;
      const targetDate = input.targetDate ?? r.p.targetDate;
      if (targetDate < startDate)
        err(422, 'VALIDATION_FAILED', 'The target date is before the start');
      if (input.title !== undefined) r.p.title = input.title;
      if (input.titleAr !== undefined) r.p.titleAr = input.titleAr;
      if (input.scope !== undefined) r.p.scope = input.scope;
      if (input.visibility !== undefined) r.p.visibility = input.visibility;
      if (input.budget !== undefined) r.p.budget = input.budget;
      if (input.currency !== undefined) r.p.currency = input.currency;
      if (input.clientReference !== undefined) r.p.clientReference = input.clientReference;
      if (input.ownerMembershipId !== undefined) r.p.ownerMembershipId = input.ownerMembershipId;
      if (input.departmentId !== undefined) r.p.departmentId = input.departmentId;
      if (input.objective !== undefined) r.p.objective = input.objective;
      r.p.startDate = startDate;
      r.p.targetDate = targetDate;
      r.p.version += 1;
      r.p.updatedAt = now();
      return toDetail(r);
    },
    async deleteProject(pid) {
      if (!can('project.archive')) err(403, 'FORBIDDEN', 'Forbidden');
      const r = find(pid);
      st.projects.splice(st.projects.indexOf(r), 1);
    },
    async addMember(pid, input) {
      if (!can('project.manage_members')) err(403, 'FORBIDDEN', 'Forbidden');
      const r = find(pid);
      writable(r);
      if (r.members.some((m) => m.membershipId === input.membershipId))
        err(409, 'PROJECT_MEMBER_EXISTS', 'Already a member of this project');
      r.members.push({ membershipId: input.membershipId, role: input.role, addedAt: now() });
      const added = (await toDetail(r)).members.find((m) => m.membershipId === input.membershipId);
      return added ?? err(404, 'NOT_FOUND', 'Member not found');
    },
    async updateMember(pid, mid, input) {
      if (!can('project.manage_members')) err(403, 'FORBIDDEN', 'Forbidden');
      const r = find(pid);
      writable(r);
      if (mid === r.p.ownerMembershipId)
        err(409, 'PROJECT_OWNER_LOCKED', 'The owner stays on the team');
      const row = r.members.find((m) => m.membershipId === mid);
      if (!row) return err(404, 'NOT_FOUND', 'Project member not found');
      row.role = input.role;
      const changed = (await toDetail(r)).members.find((m) => m.membershipId === mid);
      return changed ?? err(404, 'NOT_FOUND', 'Project member not found');
    },
    async removeMember(pid, mid) {
      if (!can('project.manage_members')) err(403, 'FORBIDDEN', 'Forbidden');
      const r = find(pid);
      writable(r);
      if (mid === r.p.ownerMembershipId)
        err(422, 'PROJECT_OWNER_LOCKED', 'The owner stays on the team');
      const before = r.members.length;
      r.members = r.members.filter((m) => m.membershipId !== mid);
      if (r.members.length === before) err(404, 'NOT_FOUND', 'Project member not found');
    },
    async listTemplates(): Promise<ProjectTemplate[]> {
      return BUILTIN_TEMPLATES.map((t) => ({
        id: null,
        key: t.key,
        builtin: true,
        name: t.name,
        nameAr: t.nameAr ?? null,
        description: t.description,
        definition: t.definition,
        createdAt: null,
      }));
    },
  };
}
