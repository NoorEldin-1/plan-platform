/**
 * API client of the monthly content plan (`/content-plan/*`): posts, the idea bank and spreadsheet imports.
 *
 * Pure module (no `server-only`, no Next imports) so it is unit-testable; server wiring is `content-plan.server.ts`.
 */
import type {
  ChannelState,
  CommitPlanImportBody,
  ConvertPlanIdeaBody,
  CreatePlanImportBody,
  PlanChannel,
  PlanStatus,
  PlanType,
  RowIssue,
  StagePlanRowsBody,
  UpdatePlanIdeaBody,
  UpdatePlanPostBody,
} from '@plan/validation';
import type { OrgTransport } from './org';
import { makeCall, qs } from './rest';

export interface PlanPostChannel {
  channel: PlanChannel;
  caption: string | null;
  state: ChannelState;
  url: string | null;
  error: string | null;
  publishedAt: string | null;
  views: number | null;
  engagement: number | null;
}
export interface PlanPost {
  id: string;
  projectId: string | null;
  projectName: string | null;
  projectNameAr: string | null;
  product: string | null;
  /** `YYYY-MM-DD` and `HH:MM` in the organization's time zone: never convert them. */
  plannedDate: string;
  plannedTime: string | null;
  type: PlanType;
  heading: string;
  caption: string;
  hashtags: string;
  imageBrief: string;
  designUrl: string | null;
  status: PlanStatus;
  notes: string;
  owner: { membershipId: string; displayName: string } | null;
  rating: number | null;
  views: number;
  engagement: number;
  late: boolean;
  channels: PlanPostChannel[];
  externalRef: string | null;
  externalUrl: string | null;
  /** In One OS, but changed here since it was sent. */
  externalChanged: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface PlanPostPage {
  items: PlanPost[];
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
  summary: { posts: number; published: number; views: number; engagement: number; late: number };
}
export interface PlanPostQuery {
  month?: string;
  scope?: string;
  status?: PlanStatus;
  channel?: PlanChannel;
  type?: PlanType;
  late?: 'true';
  q?: string;
  sort?: 'date' | 'rating' | 'views';
  page?: number;
  pageSize?: number;
}
export type PlanChannelInput = {
  channel: PlanChannel;
  caption?: string | null;
  state?: ChannelState;
  url?: string | null;
  error?: string | null;
  views?: number | null;
  engagement?: number | null;
};
export type PlanPostPatch = Omit<UpdatePlanPostBody, 'expectedVersion' | 'channels'> & {
  channels?: PlanChannelInput[];
};
export type PlanPostInput = Omit<PlanPostPatch, 'plannedDate' | 'rating'> & { plannedDate: string };

export interface PlanIdea {
  id: string;
  title: string;
  details: string;
  channels: PlanChannel[];
  projectId: string | null;
  projectName: string | null;
  projectNameAr: string | null;
  product: string | null;
  status: 'open' | 'converted' | 'archived';
  postId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface PlanIdeaPage {
  items: PlanIdea[];
  total: number;
  page: number;
  pageSize: number;
  canWrite: boolean;
}
export type PlanIdeaPatch = Omit<UpdatePlanIdeaBody, 'expectedVersion'>;
export type PlanIdeaInput = PlanIdeaPatch & { title: string };

export interface ImportPreviewRow {
  rowNo: number;
  issues: RowIssue[];
  duplicate: null | {
    kind: 'id' | 'content' | 'in_file';
    postId: string | null;
    rowNo: number | null;
  };
  suggested: 'insert' | 'update' | 'skip';
}
export interface ImportPreview {
  rows: ImportPreviewRow[];
  posts: PlanPost[];
}
export interface ImportResult {
  id: string;
  status: 'staged' | 'committed' | 'undone';
  fileName: string;
  inserted: number;
  updated: number;
  skipped: number;
  firstDate: string | null;
  notImported: { rowNo: number; reason: string }[];
  /** Undo only: posts changed since the import, left as they are. */
  kept?: { rowNo: number; postId: string }[];
}

/** The link to One OS, which publishes the posts. Nothing of it is shown while `available` is false. */
export interface OneOsStatus {
  available: boolean;
  connected: boolean;
  workspaceName: string | null;
  keyHint: string | null;
  connectedAt: string | null;
  syncedAt: string | null;
  problem: 'key' | 'rejected' | 'gone' | 'busy' | 'unavailable' | null;
  canManage: boolean;
  canSend: boolean;
}
export interface OneOsSendResult {
  postId: string;
  ok: boolean;
  code: string | null;
  /** The words of One OS, when it gave a reason. */
  message: string | null;
  post: PlanPost | null;
}

export interface ContentPlanApi {
  listPosts(q?: PlanPostQuery): Promise<PlanPostPage>;
  getPost(id: string): Promise<PlanPost>;
  createPost(input: PlanPostInput): Promise<PlanPost>;
  updatePost(id: string, expectedVersion: number, patch: PlanPostPatch): Promise<PlanPost>;
  archivePost(id: string, expectedVersion: number): Promise<PlanPost>;
  restorePost(id: string, expectedVersion: number): Promise<PlanPost>;
  listIdeas(q?: { q?: string; page?: number; pageSize?: number }): Promise<PlanIdeaPage>;
  createIdea(input: PlanIdeaInput): Promise<PlanIdea>;
  updateIdea(id: string, expectedVersion: number, patch: PlanIdeaPatch): Promise<PlanIdea>;
  archiveIdea(id: string, expectedVersion: number): Promise<PlanIdea>;
  convertIdea(id: string, body: ConvertPlanIdeaBody): Promise<PlanPost>;
  lastMapping(signature: string): Promise<{ mapping: unknown }>;
  startImport(body: CreatePlanImportBody): Promise<ImportResult>;
  getImport(id: string): Promise<ImportResult>;
  stageRows(id: string, rows: StagePlanRowsBody['rows']): Promise<{ rows: number }>;
  previewImport(id: string): Promise<ImportPreview>;
  commitImport(id: string, decisions: CommitPlanImportBody['decisions']): Promise<ImportResult>;
  undoImport(id: string): Promise<ImportResult>;
  oneOs(): Promise<OneOsStatus>;
  connectOneOs(apiKey: string): Promise<OneOsStatus>;
  disconnectOneOs(): Promise<OneOsStatus>;
  sendToOneOs(postIds: string[]): Promise<{ results: OneOsSendResult[] }>;
  takeBack(id: string, expectedVersion: number): Promise<PlanPost>;
}

export function createHttpContentPlanApi(transport: OrgTransport): ContentPlanApi {
  const call = makeCall(transport);
  const base = '/content-plan';
  const at = (kind: string, id: string) => `${base}/${kind}/${encodeURIComponent(id)}`;
  return {
    listPosts: (q = {}) => call('GET', `${base}/posts${qs({ ...q })}`),
    getPost: (id) => call('GET', at('posts', id)),
    createPost: (input) => call('POST', `${base}/posts`, input),
    updatePost: (id, expectedVersion, patch) =>
      call('PATCH', at('posts', id), { ...patch, expectedVersion }),
    archivePost: (id, expectedVersion) =>
      call('POST', `${at('posts', id)}/archive`, { expectedVersion }),
    restorePost: (id, expectedVersion) =>
      call('POST', `${at('posts', id)}/restore`, { expectedVersion }),
    listIdeas: (q = {}) => call('GET', `${base}/ideas${qs({ ...q })}`),
    createIdea: (input) => call('POST', `${base}/ideas`, input),
    updateIdea: (id, expectedVersion, patch) =>
      call('PATCH', at('ideas', id), { ...patch, expectedVersion }),
    archiveIdea: (id, expectedVersion) =>
      call('POST', `${at('ideas', id)}/archive`, { expectedVersion }),
    convertIdea: (id, body) => call('POST', `${at('ideas', id)}/convert`, body),
    lastMapping: (signature) => call('GET', `${base}/imports/last-mapping${qs({ signature })}`),
    startImport: (body) => call('POST', `${base}/imports`, body),
    getImport: (id) => call('GET', at('imports', id)),
    stageRows: (id, rows) => call('PUT', `${at('imports', id)}/rows`, { rows }),
    previewImport: (id) => call('GET', `${at('imports', id)}/preview`),
    commitImport: (id, decisions) => call('POST', `${at('imports', id)}/commit`, { decisions }),
    undoImport: (id) => call('POST', `${at('imports', id)}/undo`),
    oneOs: () => call('GET', `${base}/one-os`),
    connectOneOs: (apiKey) => call('PUT', `${base}/one-os`, { apiKey }),
    disconnectOneOs: () => call('DELETE', `${base}/one-os`),
    sendToOneOs: (postIds) => call('POST', `${base}/one-os/send`, { postIds }),
    takeBack: (id, expectedVersion) =>
      call('POST', `${at('posts', id)}/take-back`, { expectedVersion }),
  };
}
