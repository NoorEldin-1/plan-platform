/**
 * API client of the Plan Assistant (agent). Pure module over the injected transport (unit-testable); server wiring is
 * `assistant.server.ts`. The turn itself streams through the `/assistant/stream` route handler (server-sent events);
 * writes only run when the user confirms an action card.
 */
import type { OrgTransport } from './org';
import { makeCall } from './rest';

export type AssistantLocale = 'en' | 'ar';

export interface AssistantConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string | null;
  toolName: string | null;
  ok: boolean | null;
  actionId: string | null;
  createdAt: string;
}

export type AssistantActionStatus =
  'pending' | 'running' | 'confirmed' | 'rejected' | 'expired' | 'failed';

export interface AssistantAction {
  id: string;
  conversationId: string;
  tool: string;
  args: Record<string, unknown>;
  summary: string;
  status: AssistantActionStatus;
  result: unknown;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface AssistantDetail {
  conversation: AssistantConversation;
  messages: AssistantMessage[];
  actions: AssistantAction[];
}

export interface AssistantDecision {
  action: AssistantAction;
  followUp: string | null;
}

export interface AssistantContext {
  route?: string;
  projectId?: string;
  taskId?: string;
}

/** Events of one streamed turn. */
export type AssistantEvent =
  | { type: 'token'; text: string }
  | { type: 'tool_call'; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; name: string; ok: boolean; code?: string }
  | { type: 'action_pending'; action: AssistantAction }
  | { type: 'done'; conversationId: string; steps: number }
  | { type: 'error'; code: string; message: string };

const EVENT_TYPES = new Set([
  'token',
  'tool_call',
  'tool_result',
  'action_pending',
  'done',
  'error',
]);

/**
 * Incremental SSE parser: feed it chunks, it returns the complete events seen so far (unknown or malformed frames are
 * skipped) and keeps the unfinished tail for the next chunk.
 */
export function createSseParser(): (chunk: string) => AssistantEvent[] {
  let buffer = '';
  return (chunk) => {
    buffer += chunk.replace(/\r\n/g, '\n');
    const out: AssistantEvent[] = [];
    let cut = buffer.indexOf('\n\n');
    while (cut !== -1) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const type = /^event: ?(.+)$/m.exec(frame)?.[1]?.trim();
      const data = frame
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (type && EVENT_TYPES.has(type)) {
        try {
          out.push({ type, ...(JSON.parse(data || '{}') as object) } as AssistantEvent);
        } catch {
          // a malformed frame is dropped, the stream goes on
        }
      }
      cut = buffer.indexOf('\n\n');
    }
    return out;
  };
}

/** Ids from the current app route, so the assistant knows what the user is looking at. */
export function contextFromPath(pathname: string): AssistantContext {
  const id = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
  const project = new RegExp(`/projects/${id}`, 'i').exec(pathname)?.[1];
  const task = new RegExp(`/tasks/${id}`, 'i').exec(pathname)?.[1];
  return {
    route: pathname.slice(0, 300),
    ...(project ? { projectId: project.toLowerCase() } : {}),
    ...(task ? { taskId: task.toLowerCase() } : {}),
  };
}

/** Where an item the assistant created or changed lives in the app (null when unknown). */
export function resultLink(tool: string, result: unknown): string | null {
  const data = (result as { data?: Record<string, unknown> } | null)?.data;
  if (!data || typeof data.id !== 'string') return null;
  const id = encodeURIComponent(data.id);
  if (/task/.test(tool)) return `/tasks/${id}`;
  if (/project/.test(tool)) return `/projects/${id}`;
  return null;
}

export interface AssistantApi {
  list(): Promise<AssistantConversation[]>;
  create(): Promise<AssistantConversation>;
  get(id: string): Promise<AssistantDetail>;
  confirm(id: string, locale: AssistantLocale): Promise<AssistantDecision>;
  reject(id: string, locale: AssistantLocale): Promise<AssistantDecision>;
}

export function createHttpAssistantApi(transport: OrgTransport): AssistantApi {
  const call = makeCall(transport);
  const enc = encodeURIComponent;
  return {
    list: () => call('GET', '/ai/agent/conversations'),
    create: () => call('POST', '/ai/agent/conversations', {}),
    get: (id) => call('GET', `/ai/agent/conversations/${enc(id)}`),
    confirm: (id, locale) => call('POST', `/ai/agent/actions/${enc(id)}/confirm`, { locale }),
    reject: (id, locale) => call('POST', `/ai/agent/actions/${enc(id)}/reject`, { locale }),
  };
}
