/**
 * API client for the AI assistant (task 4.4). Pure module over the injected transport (unit-testable); server wiring
 * is `ai.server.ts`. The API re-checks every permission; proposals are only applied by an explicit human action.
 */
import type { OrgTransport } from './org';
import { makeCall, qs } from './rest';

export const AI_CAPABILITIES = [
  'planning',
  'decomposition',
  'risks',
  'summary',
  'content_draft',
  'workload',
  'report_query',
  'knowledge',
] as const;
export type AiCapability = (typeof AI_CAPABILITIES)[number];

export type ProposalStatus = 'pending' | 'applying' | 'applied' | 'rejected' | 'failed' | 'expired';

export interface AiProposal {
  id: string;
  capability: AiCapability;
  action: 'tasks.create' | 'risks.create' | 'content.create_draft';
  targetType: 'project' | 'task' | 'brand';
  targetId: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  status: ProposalStatus;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
  result: { created: { type: string; id: string }[] } | null;
}

export interface AiCitation {
  sourceType: 'knowledge_document' | 'task' | 'project';
  sourceId: string;
  title: string;
  snippet: string;
}

export interface AiReport {
  type: string;
  columns: { key: string; label?: string }[];
  rows: Record<string, unknown>[];
  rowCount: number;
}

export interface AiAnswer {
  capability: AiCapability;
  answer: string | null;
  proposal: AiProposal | null;
  citations: AiCitation[];
  report: AiReport | null;
  rejectedToolCalls: string[];
  /** Matching sources the person may not read: never sent to the model, only counted. */
  excluded: number;
  provider: string;
  model: string;
  /** Audit correlation id of the request. */
  correlationId: string | null;
  /** Values masked before the prompt left the platform. */
  redactions: number;
}

/** Body of one use-case request (the API validates it again). */
export interface AiAskInput {
  capability: AiCapability;
  prompt?: string;
  projectId?: string;
  taskId?: string;
  brandId?: string;
  notes?: string;
}

export interface PickOption {
  id: string;
  label: string;
}

export interface AiApi {
  ask(input: AiAskInput): Promise<AiAnswer>;
  apply(proposal: Pick<AiProposal, 'id' | 'payload' | 'payloadHash'>): Promise<AiProposal>;
  reject(id: string): Promise<AiProposal>;
  /** The person's own proposals that still wait for a decision (they survive a reload). */
  pending(): Promise<AiProposal[]>;
  projects(): Promise<PickOption[]>;
  tasks(projectId: string): Promise<PickOption[]>;
  brands(): Promise<PickOption[]>;
}

const PATH: Record<AiCapability, string> = {
  planning: 'planning',
  decomposition: 'decomposition',
  risks: 'risks',
  summary: 'summary',
  content_draft: 'content-draft',
  workload: 'workload',
  report_query: 'report-query',
  knowledge: 'knowledge',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: string): string => {
  if (!UUID.test(v)) throw new Error('invalid id');
  return v;
};
const text = (v: string | undefined): string | undefined => {
  const s = v?.trim();
  return s ? s : undefined;
};

/** The request body of a use-case: only the fields that use-case accepts (the API rejects unknown keys). */
export function askBody(input: AiAskInput): Record<string, string> {
  const prompt = text(input.prompt);
  const pick = (o: Record<string, string | undefined>): Record<string, string> =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Record<
      string,
      string
    >;
  switch (input.capability) {
    case 'planning':
      return pick({ projectId: input.projectId, prompt });
    case 'decomposition':
      return pick({ taskId: input.taskId, prompt });
    case 'risks':
    case 'workload':
      return pick({ projectId: input.projectId, prompt });
    case 'summary':
      return pick({ notes: text(input.notes), projectId: input.projectId });
    case 'content_draft':
      return pick({ brandId: input.brandId, prompt });
    case 'report_query':
      return pick({ question: prompt, projectId: input.projectId });
    case 'knowledge':
      return pick({ question: prompt, projectId: input.projectId });
  }
}

export function createHttpAiApi(transport: OrgTransport): AiApi {
  const call = makeCall(transport);
  return {
    ask: (input) => call('POST', `/ai/assist/${PATH[input.capability]}`, askBody(input)),
    apply: async (p) =>
      call('POST', `/ai/proposals/${id(p.id)}/apply`, {
        payloadHash: p.payloadHash,
        payload: p.payload,
      }),
    reject: async (pid) => call('POST', `/ai/proposals/${id(pid)}/reject`, {}),
    pending: async () => call('GET', '/ai/proposals'),
    projects: async () => {
      const page = await call<{ items: { id: string; code: string; title: string }[] }>(
        'GET',
        `/projects${qs({ limit: 100 })}`,
      );
      return page.items.map((p) => ({ id: p.id, label: `${p.code} · ${p.title}` }));
    },
    tasks: async (projectId) => {
      const page = await call<{ items: { id: string; code: string; title: string }[] }>(
        'GET',
        `/projects/${id(projectId)}/tasks${qs({ limit: 100 })}`,
      );
      return page.items.map((t) => ({ id: t.id, label: `${t.code} · ${t.title}` }));
    },
    brands: async () => {
      const page = await call<{ items: { id: string; name: string }[] }>(
        'GET',
        `/brands${qs({ limit: 100 })}`,
      );
      return page.items.map((b) => ({ id: b.id, label: b.name }));
    },
  };
}

/** The permission the person needs to apply a proposal (the API checks it again; this only explains a disabled button). */
export const PROPOSAL_PERMISSION: Record<AiProposal['action'], string> = {
  'tasks.create': 'task.create',
  'risks.create': 'project.update',
  'content.create_draft': 'social.create_content',
};

/** Error codes that mean "the assistant is unavailable right now" (normal work keeps going). */
export const AI_UNAVAILABLE_CODES: readonly string[] = [
  'AI_UNAVAILABLE',
  'AI_BUDGET_EXCEEDED',
  'AI_POLICY_DENIED',
  'UNAVAILABLE',
];
