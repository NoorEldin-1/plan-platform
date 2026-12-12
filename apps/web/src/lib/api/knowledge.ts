/**
 * API client for the knowledge base (task 3.13). Pure module over the injected transport (unit-testable); server
 * wiring is `workspace.server.ts`.
 */
import type { OrgTransport } from './org';
import { makeCall, qs } from './rest';

export type DocumentKind = 'document' | 'article';
export type DocumentStatus = 'draft' | 'in_review' | 'published' | 'archived';

export interface Person {
  membershipId: string;
  displayName: string;
}

export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  department: { id: string; name: string } | null;
  canManage: boolean;
  version: number;
}

export interface KnowledgeDocument {
  id: string;
  folderId: string | null;
  department: { id: string; name: string } | null;
  kind: DocumentKind;
  title: string;
  excerpt: string;
  status: DocumentStatus;
  author: Person;
  reviewer: Person | null;
  reviewNote: string | null;
  publishedAt: string | null;
  canEdit: boolean;
  canReview: boolean;
  version: number;
  updatedAt: string;
}

export interface KnowledgeDocumentDetail extends KnowledgeDocument {
  /** Sanitized Tiptap document (or null). */
  body: unknown;
}

export interface SearchHit {
  id: string;
  title: string;
  kind: DocumentKind;
  status: DocumentStatus;
  folderId: string | null;
  /** Plain text; matches are wrapped in `<<` and `>>`. */
  snippet: string;
  rank: number;
}

export interface KnowledgeApi {
  listFolders(): Promise<{ items: Folder[]; canCreate: boolean }>;
  createFolder(input: {
    name: string;
    parentId?: string | null;
    departmentId?: string | null;
  }): Promise<Folder>;
  listDocuments(filters?: {
    folderId?: string;
    root?: boolean;
    status?: DocumentStatus | 'all';
  }): Promise<{ items: KnowledgeDocument[]; canCreate: boolean }>;
  getDocument(id: string): Promise<KnowledgeDocumentDetail>;
  createDocument(input: {
    title: string;
    kind: DocumentKind;
    folderId?: string | null;
    body?: unknown;
  }): Promise<KnowledgeDocumentDetail>;
  updateDocument(
    id: string,
    input: { expectedVersion: number; title?: string; body?: unknown },
  ): Promise<KnowledgeDocumentDetail>;
  submit(id: string, expectedVersion: number): Promise<KnowledgeDocumentDetail>;
  review(
    id: string,
    input: { expectedVersion: number; decision: 'approve' | 'reject'; note?: string | null },
  ): Promise<KnowledgeDocumentDetail>;
  archive(id: string, expectedVersion: number): Promise<KnowledgeDocumentDetail>;
  revise(id: string, expectedVersion: number): Promise<KnowledgeDocumentDetail>;
  search(q: string, limit?: number): Promise<{ items: SearchHit[] }>;
}

export function createHttpKnowledgeApi(transport: OrgTransport): KnowledgeApi {
  const call = makeCall(transport);
  const id = (v: string) => encodeURIComponent(v);
  return {
    listFolders: () => call('GET', '/knowledge/folders'),
    createFolder: (input) => call('POST', '/knowledge/folders', input),
    listDocuments: (f = {}) =>
      call(
        'GET',
        `/knowledge/documents${qs({ folderId: f.folderId, root: f.root ? '1' : undefined, status: f.status })}`,
      ),
    getDocument: (did) => call('GET', `/knowledge/documents/${id(did)}`),
    createDocument: (input) => call('POST', '/knowledge/documents', input),
    updateDocument: (did, input) => call('PATCH', `/knowledge/documents/${id(did)}`, input),
    submit: (did, expectedVersion) =>
      call('POST', `/knowledge/documents/${id(did)}/submit`, { expectedVersion }),
    review: (did, input) => call('POST', `/knowledge/documents/${id(did)}/review`, input),
    archive: (did, expectedVersion) =>
      call('POST', `/knowledge/documents/${id(did)}/archive`, { expectedVersion }),
    revise: (did, expectedVersion) =>
      call('POST', `/knowledge/documents/${id(did)}/revise`, { expectedVersion }),
    search: (q, limit) => call('GET', `/knowledge/search${qs({ q, limit })}`),
  };
}

/** Splits a search snippet into plain and highlighted runs (the API marks matches with `<<` and `>>`). */
export function snippetParts(snippet: string): { text: string; match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  const re = /<<(.*?)>>/gs;
  let last = 0;
  for (const m of snippet.matchAll(re)) {
    if (m.index > last) parts.push({ text: snippet.slice(last, m.index), match: false });
    parts.push({ text: m[1] ?? '', match: true });
    last = m.index + m[0].length;
  }
  if (last < snippet.length) parts.push({ text: snippet.slice(last), match: false });
  return parts;
}

interface RichNode {
  type?: string;
  text?: string;
  content?: RichNode[];
}

/** Plain paragraphs of a sanitized Tiptap document (what the read view renders, never as HTML). */
export function richParagraphs(body: unknown): string[] {
  const out: string[] = [];
  const text = (n: RichNode): string =>
    n.type === 'text'
      ? (n.text ?? '')
      : (n.content ?? []).map(text).join(n.type === 'hardBreak' ? '\n' : '');
  const walk = (n: RichNode): void => {
    if (!n || typeof n !== 'object') return;
    if (
      n.type === 'doc' ||
      n.type === 'bulletList' ||
      n.type === 'orderedList' ||
      n.type === 'listItem'
    )
      (n.content ?? []).forEach(walk);
    else {
      const t = text(n).trim();
      if (t) out.push(t);
    }
  };
  walk(body as RichNode);
  return out;
}

/** A Tiptap document from plain text: blank lines separate paragraphs. */
export function plainToRich(text: string): unknown {
  const paras = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return {
    type: 'doc',
    content: paras.map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })),
  };
}
