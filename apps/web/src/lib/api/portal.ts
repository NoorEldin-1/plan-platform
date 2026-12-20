/**
 * API client for the client portal (task 3.11): the client's own read API (`/portal/*`) and the staff side that
 * grants access and shares things (`/projects/:id/client-access`). Pure module (no `server-only`, no Next imports):
 * it talks to the REST API through the injected transport, so it is unit-testable. Server wiring: `portal.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export type ClientDecision = 'approve' | 'reject' | 'request_changes';

export interface PortalDecision {
  decision: ClientDecision;
  reason: string | null;
  decidedAt: string;
}

export interface PortalApprovalState {
  requestId: string;
  status: string;
  revision: number;
  current: boolean;
  canDecide: boolean;
  myDecision: PortalDecision | null;
}

export interface PortalProjectSummary {
  id: string;
  title: string;
  titleAr: string | null;
  status: string;
  startDate: string;
  targetDate: string;
  pendingApprovals: number;
}

export interface PortalDeliverable {
  id: string;
  name: string;
  nameAr: string | null;
  dueDate: string | null;
  status: string;
  milestoneId: string | null;
  revision: number;
  file: { name: string; mimeType: string; sizeBytes: number; downloadable: boolean } | null;
  approval: PortalApprovalState | null;
}

export interface PortalProject {
  /** The delivery procedure still holds the work back from clients (until the quality check passes). */
  workHidden?: boolean;
  project: {
    id: string;
    title: string;
    titleAr: string | null;
    status: string;
    startDate: string;
    targetDate: string;
  };
  milestones: {
    id: string;
    name: string;
    nameAr: string | null;
    dueDate: string;
    status: string;
    achievedAt: string | null;
  }[];
  deliverables: PortalDeliverable[];
  comments: { id: string; authorName: string; text: string; createdAt: string }[];
}

export interface PortalApprovalItem extends PortalApprovalState {
  requestedAt: string;
  project: { id: string; title: string; titleAr: string | null };
  deliverable: { id: string; name: string; nameAr: string | null };
}

export interface PortalDownload {
  url: string;
  expiresAt: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface ClientShare {
  id: string;
  resourceType: string;
  resourceId: string;
  revision: number | null;
  audience: 'all' | 'named';
  recipientIds: string[];
  sharedAt: string;
}

export interface ClientGrant {
  id: string;
  membershipId: string;
  displayName: string;
  email: string;
  createdAt: string;
  expiresAt: string | null;
}

export interface ClientAccessOverview {
  grants: ClientGrant[];
  eligibleClients: { membershipId: string; displayName: string; email: string }[];
  milestones: { id: string; name: string; dueDate: string; share: ClientShare | null }[];
  deliverables: {
    id: string;
    name: string;
    latestRevision: number | null;
    share: ClientShare | null;
    approval: { requestId: string; status: string; revision: number } | null;
  }[];
  comments: {
    id: string;
    text: string;
    authorName: string;
    createdAt: string;
    share: ClientShare | null;
  }[];
  /** Deliverables are held back from clients by the delivery procedure (until S8); null when nothing is held. */
  procedureHold?: {
    requires: { code: string; name: string; nameAr: string };
    current: { code: string; name: string; nameAr: string } | null;
  } | null;
}

export interface PortalContentItem {
  requestId: string;
  status: string;
  revision: number;
  versionNo: number;
  title: string;
  brandName: string;
  channels: { provider: string; accountName: string }[];
  requestedAt: string;
  reviewable: boolean;
  canDecide: boolean;
  myDecision: PortalDecision | null;
}

export interface PortalContentDetail extends PortalContentItem {
  brief: string | null;
  caption: string;
  variants: {
    provider: string;
    accountName: string;
    copy: string;
    media: {
      fileId: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      kind: 'image' | 'video' | 'document';
    }[];
  }[];
}

export type ShareableType = 'milestone' | 'deliverable' | 'comment';

export interface PortalApi {
  listProjects(): Promise<{ items: PortalProjectSummary[] }>;
  getProject(projectId: string): Promise<PortalProject>;
  listApprovals(): Promise<{ items: PortalApprovalItem[] }>;
  decide(
    requestId: string,
    input: { decision: ClientDecision; reason?: string; resourceRevision: number },
  ): Promise<{ requestId: string; status: string }>;
  download(projectId: string, deliverableId: string): Promise<PortalDownload>;
  // content approvals (task 3.3b)
  listContentApprovals(): Promise<{ items: PortalContentItem[] }>;
  getContentApproval(requestId: string): Promise<PortalContentDetail>;
  decideContent(
    requestId: string,
    input: { decision: 'approve' | 'request_changes'; reason?: string; resourceRevision: number },
  ): Promise<{ requestId: string; status: string }>;
  downloadContentFile(requestId: string, fileId: string): Promise<PortalDownload>;
  // staff side
  accessOverview(projectId: string): Promise<ClientAccessOverview>;
  grantAccess(
    projectId: string,
    input: { membershipId: string; expiresAt?: string },
  ): Promise<ClientGrant>;
  /** Invite a client to this project by e-mail; returns the one-time link (also e-mailed). */
  inviteClient(
    projectId: string,
    input: { email: string; locale?: 'en' | 'ar' },
  ): Promise<{ email: string; inviteLink: string; expiresAt: string }>;
  revokeAccess(projectId: string, grantId: string): Promise<void>;
  share(
    projectId: string,
    input: {
      resourceType: ShareableType;
      resourceId: string;
      revision?: number;
      audience?: 'all' | 'named';
      membershipIds?: string[];
    },
  ): Promise<ClientShare>;
  unshare(projectId: string, shareId: string): Promise<void>;
  requestApproval(
    projectId: string,
    deliverableId: string,
  ): Promise<{ requestId: string; status: string; revision: number }>;
}

export function createHttpPortalApi(transport: OrgTransport): PortalApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    const e = (
      res.body as
        | { error?: { code?: string; message?: string; details?: unknown; correlationId?: string } }
        | undefined
    )?.error;
    throw new OrgApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? 'Request failed',
      e?.details,
      e?.correlationId,
    );
  }
  const id = (v: string) => encodeURIComponent(v);
  const access = (projectId: string) => `/projects/${id(projectId)}/client-access`;
  return {
    listProjects: () => call('GET', '/portal/projects'),
    getProject: (pid) => call('GET', `/portal/projects/${id(pid)}`),
    listApprovals: () => call('GET', '/portal/approvals'),
    decide: (rid, input) => call('POST', `/portal/approvals/${id(rid)}/decisions`, input),
    download: (pid, did) =>
      call('GET', `/portal/projects/${id(pid)}/deliverables/${id(did)}/download`),
    listContentApprovals: () => call('GET', '/portal/content-approvals'),
    getContentApproval: (rid) => call('GET', `/portal/content-approvals/${id(rid)}`),
    decideContent: (rid, input) =>
      call('POST', `/portal/content-approvals/${id(rid)}/decisions`, input),
    downloadContentFile: (rid, fid) =>
      call('GET', `/portal/content-approvals/${id(rid)}/files/${id(fid)}/download`),
    accessOverview: (pid) => call('GET', access(pid)),
    grantAccess: (pid, input) => call('POST', `${access(pid)}/grants`, input),
    inviteClient: (pid, input) => call('POST', `${access(pid)}/invitations`, input),
    revokeAccess: async (pid, gid) => {
      await call('DELETE', `${access(pid)}/grants/${id(gid)}`);
    },
    share: (pid, input) => call('PUT', `${access(pid)}/shares`, input),
    unshare: async (pid, sid) => {
      await call('DELETE', `${access(pid)}/shares/${id(sid)}`);
    },
    requestApproval: (pid, deliverableId) =>
      call('POST', `${access(pid)}/approvals`, { deliverableId }),
  };
}
