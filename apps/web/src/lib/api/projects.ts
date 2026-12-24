/**
 * API client for the projects endpoints (task 2.1), until a generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): `createHttpProjectsApi` talks to the REST API through the same
 * injected transport the organization client uses, so it is unit-testable; `projects-mock.ts` implements the same
 * {@link ProjectsApi} for dev tools. Server-side wiring (session token, organization header) is `projects.server.ts`.
 */
import type {
  BuiltinTemplate,
  DeliveryBlocker,
  ProjectMemberRole,
  ProjectStatus,
  ProjectVisibility,
  TemplateDefinition,
} from '@plan/validation';
import { OrgApiError, type OrgTransport, type Page } from './org';

export type { ProjectMemberRole, ProjectStatus, ProjectVisibility, DeliveryBlocker };

export interface ProjectCapabilities {
  update: boolean;
  archive: boolean;
  deliver: boolean;
  manageMembers: boolean;
  /** Delete files of the project (Files tab, Studio, deliverable versions). */
  deleteFiles: boolean;
}

export interface Project {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: ProjectStatus;
  visibility: ProjectVisibility;
  readOnly: boolean;
  version: number;
  owner: { membershipId: string; userId: string; displayName: string; email: string };
  workspaceId: string | null;
  departmentId: string | null;
  clientReference: string | null;
  objective: string | null;
  scope: string | null;
  startDate: string;
  targetDate: string;
  budget: string | null;
  currency: string | null;
  createdFromTemplate: string | null;
  memberCount: number;
  capabilities: ProjectCapabilities;
  transitions: ProjectStatus[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectPhase {
  id: string;
  name: string;
  nameAr: string | null;
  position: number;
}
export interface ProjectMilestone {
  id: string;
  name: string;
  nameAr: string | null;
  phaseId: string | null;
  dueDate: string;
  status: 'open' | 'achieved';
  overdue: boolean;
  achievedAt: string | null;
}
export interface ProjectDeliverable {
  id: string;
  name: string;
  nameAr: string | null;
  milestoneId: string | null;
  required: boolean;
  status: 'pending' | 'done';
  dueDate: string | null;
  completedAt: string | null;
}
export interface ProjectMember {
  membershipId: string;
  userId: string;
  displayName: string;
  email: string;
  role: ProjectMemberRole;
  isOwner: boolean;
  addedAt: string;
}

export interface ProjectDetail extends Project {
  members: ProjectMember[];
  phases: ProjectPhase[];
  milestones: ProjectMilestone[];
  deliverables: ProjectDeliverable[];
  summary: {
    milestonesTotal: number;
    milestonesAchieved: number;
    milestonesOverdue: number;
    deliverablesRequired: number;
    deliverablesRequiredDone: number;
  };
  progress: { completed: number; eligible: number; ratio: number | null };
  deliveryBlockers: DeliveryBlocker[];
  /** Delivery procedure (v1.2) the project follows, if any. */
  procedure: { primaryCode: string; hybridCodes: string[] } | null;
}

export interface ProjectTemplate {
  id: string | null;
  key: string | null;
  builtin: boolean;
  name: string;
  nameAr: string | null;
  description: string | null;
  definition: TemplateDefinition;
  createdAt: string | null;
}

export interface ProjectListQuery {
  limit?: number;
  cursor?: string;
  q?: string;
  status?: ProjectStatus | 'all';
  ownerMembershipId?: string;
  departmentId?: string;
}

export interface CreateProjectBody {
  title: string;
  titleAr?: string;
  code: string;
  ownerMembershipId: string;
  departmentId?: string | null;
  workspaceId?: string | null;
  clientReference?: string;
  objective?: string;
  scope?: string;
  startDate: string;
  targetDate: string;
  visibility?: ProjectVisibility;
  budget?: string;
  currency?: string;
  templateKey?: string;
  templateId?: string;
  members?: { membershipId: string; role: ProjectMemberRole }[];
  phases?: { name: string; nameAr?: string }[];
  milestones?: { name: string; nameAr?: string; dueDate: string; phaseIndex?: number }[];
  deliverables?: { name: string; nameAr?: string; required: boolean }[];
  /** Delivery procedure (v1.2): the project follows a procedure template. */
  procedure?: CreateProjectProcedureBody;
}

export interface CreateProjectProcedureBody {
  templateId: string;
  recommendationId?: string;
  chosenReason: string;
  roles: { role: string; membershipId?: string | null; teamId?: string | null }[];
  tailoring: {
    action:
      | { kind: 'merge'; from: string; to: string }
      | { kind: 'add_hybrid_track'; fromCode: string; tracks: string[] };
    reason: string;
  }[];
  hybridCodes: string[];
}

/** Fields of an existing project that its editors may change; only the given ones change. */
export interface UpdateProjectBody {
  title?: string;
  titleAr?: string | null;
  ownerMembershipId?: string;
  scope?: string | null;
  visibility?: Project['visibility'];
  budget?: string | null;
  currency?: string | null;
  clientReference?: string | null;
  departmentId?: string | null;
  objective?: string | null;
  startDate?: string;
  targetDate?: string;
  expectedVersion?: number;
}

export interface ProjectsApi {
  listProjects(query?: ProjectListQuery): Promise<Page<Project>>;
  getProject(id: string): Promise<ProjectDetail>;
  createProject(body: CreateProjectBody): Promise<ProjectDetail>;
  transitionProject(
    id: string,
    input: { to: ProjectStatus; expectedVersion?: number; reason?: string },
  ): Promise<ProjectDetail>;
  updateMilestone(
    projectId: string,
    milestoneId: string,
    input: { status: 'open' | 'achieved' },
  ): Promise<ProjectMilestone>;
  updateDeliverable(
    projectId: string,
    deliverableId: string,
    input: { status: 'pending' | 'done' },
  ): Promise<ProjectDeliverable>;
  createDeliverable(
    projectId: string,
    input: { name: string; nameAr?: string; required: boolean },
  ): Promise<ProjectDeliverable>;
  updateProject(id: string, input: UpdateProjectBody): Promise<ProjectDetail>;
  deleteProject(id: string): Promise<void>;
  addMember(
    projectId: string,
    input: { membershipId: string; role: ProjectMemberRole },
  ): Promise<ProjectMember>;
  updateMember(
    projectId: string,
    membershipId: string,
    input: { role: ProjectMemberRole },
  ): Promise<ProjectMember>;
  removeMember(projectId: string, membershipId: string): Promise<void>;
  listTemplates(): Promise<ProjectTemplate[]>;
}

export type { BuiltinTemplate };

function qs(query: Record<string, string | number | undefined> | undefined): string {
  const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== '');
  return entries.length
    ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`
    : '';
}

function toError(status: number, body: unknown): OrgApiError {
  const e = (
    body as
      | { error?: { code?: string; message?: string; details?: unknown; correlationId?: string } }
      | undefined
  )?.error;
  return new OrgApiError(
    status,
    e?.code ?? `HTTP_${status}`,
    e?.message ?? 'Request failed',
    e?.details,
    e?.correlationId,
  );
}

export function createHttpProjectsApi(transport: OrgTransport): ProjectsApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  const id = (v: string) => encodeURIComponent(v);
  return {
    listProjects: (q) => call('GET', `/projects${qs({ ...q })}`),
    getProject: (pid) => call('GET', `/projects/${id(pid)}`),
    createProject: (body) => call('POST', '/projects', body),
    transitionProject: (pid, input) => call('POST', `/projects/${id(pid)}/transitions`, input),
    updateMilestone: (pid, mid, input) =>
      call('PATCH', `/projects/${id(pid)}/milestones/${id(mid)}`, input),
    updateDeliverable: (pid, did, input) =>
      call('PATCH', `/projects/${id(pid)}/deliverables/${id(did)}`, input),
    createDeliverable: (pid, input) => call('POST', `/projects/${id(pid)}/deliverables`, input),
    updateProject: (pid, input) => call('PATCH', `/projects/${id(pid)}`, input),
    deleteProject: async (pid) => {
      await call('DELETE', `/projects/${id(pid)}`);
    },
    addMember: (pid, input) => call('POST', `/projects/${id(pid)}/members`, input),
    updateMember: (pid, mid, input) =>
      call('PATCH', `/projects/${id(pid)}/members/${id(mid)}`, input),
    removeMember: async (pid, mid) => {
      await call('DELETE', `/projects/${id(pid)}/members/${id(mid)}`);
    },
    listTemplates: async () =>
      (await call<{ items: ProjectTemplate[] }>('GET', '/project-templates')).items,
  };
}
