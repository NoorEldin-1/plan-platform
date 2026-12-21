import {
  createDocumentBody,
  createFolderBody,
  documentListQuery,
  reviewBody,
  searchQuery,
  submitBody,
  updateDocumentBody,
  updateFolderBody,
  versionBody,
} from '../../knowledge/knowledge.schemas.js';
import { KnowledgeService } from '../../knowledge/knowledge.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam(
  'Knowledge document id (uuid; use list_knowledge_documents or search_knowledge to find it)',
);
const folderId = idParam('Knowledge folder id (uuid; use list_knowledge_folders to find it)');

/** Knowledge base: folders, documents, the review workflow and search. Deleting a folder is a hard delete (excluded). */
export const KNOWLEDGE_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_knowledge_folders',
    module: 'knowledge',
    kind: 'read',
    sensitive: false,
    permission: 'knowledge.read',
    route: 'GET /knowledge/folders',
    description:
      'List the knowledge base folders the user can see. Use it to find a folder id before listing or filing documents.',
    input: routeInput({}),
    run: (actor) => svc(KnowledgeService).listFolders(actor),
  }),
  tool({
    name: 'create_knowledge_folder',
    module: 'knowledge',
    kind: 'write',
    sensitive: false,
    permission: 'knowledge.manage',
    route: 'POST /knowledge/folders',
    description:
      'Create a knowledge base folder. Give a name; parentId (uuid) makes it a sub-folder, departmentId (uuid) scopes a top-level folder.',
    input: routeInput({}, createFolderBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createFolderBody);
      return svc(KnowledgeService).createFolder(actor, rest);
    },
  }),
  tool({
    name: 'rename_knowledge_folder',
    module: 'knowledge',
    kind: 'write',
    sensitive: false,
    permission: 'knowledge.manage',
    route: 'PATCH /knowledge/folders/:id',
    description:
      'Rename a knowledge base folder. Pass the folder id, the new name and expectedVersion (from list_knowledge_folders).',
    input: routeInput({ id: folderId }, updateFolderBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateFolderBody);
      return svc(KnowledgeService).renameFolder(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'list_knowledge_documents',
    module: 'knowledge',
    kind: 'read',
    sensitive: false,
    permission: 'knowledge.read',
    route: 'GET /knowledge/documents',
    description:
      'List knowledge base documents, optionally in one folder (folderId uuid, or root "1" for unfiled ones), by kind or status.',
    input: routeInput({}, documentListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], documentListQuery);
      return svc(KnowledgeService).listDocuments(actor, rest);
    },
  }),
  tool({
    name: 'create_knowledge_document',
    module: 'knowledge',
    kind: 'write',
    sensitive: false,
    permission: 'knowledge.manage',
    route: 'POST /knowledge/documents',
    description:
      'Create a knowledge base document or article as a draft. Needs a title; folderId (uuid) files it; body is a rich-text (Tiptap JSON) document.',
    input: routeInput({}, createDocumentBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], createDocumentBody);
      return svc(KnowledgeService).createDocument(actor, rest);
    },
  }),
  tool({
    name: 'get_knowledge_document',
    module: 'knowledge',
    kind: 'read',
    sensitive: false,
    permission: 'knowledge.read',
    route: 'GET /knowledge/documents/:id',
    description: 'Read one knowledge base document: title, body, status, folder and version.',
    input: routeInput({ id }),
    run: (actor, args) => svc(KnowledgeService).getDocument(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'update_knowledge_document',
    module: 'knowledge',
    kind: 'write',
    sensitive: false,
    permission: 'knowledge.manage',
    route: 'PATCH /knowledge/documents/:id',
    description:
      'Edit a knowledge base document (title, body, folder). Pass expectedVersion from get_knowledge_document.',
    input: routeInput({ id }, updateDocumentBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], updateDocumentBody);
      return svc(KnowledgeService).updateDocument(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'submit_knowledge_document',
    module: 'knowledge',
    kind: 'write',
    sensitive: false,
    permission: 'knowledge.manage',
    route: 'POST /knowledge/documents/:id/submit',
    description:
      'Send a draft knowledge document for review, optionally to a reviewer (reviewerMembershipId uuid). Pass expectedVersion.',
    input: routeInput({ id }, submitBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], submitBody);
      return svc(KnowledgeService).submit(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'review_knowledge_document',
    module: 'knowledge',
    kind: 'write',
    sensitive: false,
    permission: 'knowledge.manage',
    route: 'POST /knowledge/documents/:id/review',
    description:
      'Approve (publish) or reject a knowledge document that is in review, with an optional note. Pass expectedVersion.',
    input: routeInput({ id }, reviewBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], reviewBody);
      return svc(KnowledgeService).review(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'archive_knowledge_document',
    module: 'knowledge',
    kind: 'write',
    sensitive: true,
    permission: 'knowledge.manage',
    route: 'POST /knowledge/documents/:id/archive',
    description:
      'Archive a knowledge document so it no longer shows as current (it is kept, not deleted). Pass expectedVersion.',
    input: routeInput({ id }, versionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], versionBody);
      return svc(KnowledgeService).archive(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'revise_knowledge_document',
    module: 'knowledge',
    kind: 'write',
    sensitive: false,
    permission: 'knowledge.manage',
    route: 'POST /knowledge/documents/:id/revise',
    description:
      'Reopen a published or archived knowledge document as a draft so it can be edited again. Pass expectedVersion.',
    input: routeInput({ id }, versionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], versionBody);
      return svc(KnowledgeService).revise(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'search_knowledge',
    module: 'knowledge',
    kind: 'read',
    sensitive: false,
    permission: 'knowledge.read',
    route: 'GET /knowledge/search',
    description:
      'Full-text search of the knowledge base (q is the search words). Use it to find a document id or answer a question from the docs.',
    input: routeInput({}, searchQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], searchQuery);
      return svc(KnowledgeService).search(actor, rest);
    },
  }),
];
