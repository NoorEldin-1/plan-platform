import type { FileTargetAuthorizer } from '../files/index.js';
import { authorize, departmentResource } from '../organizations/authz.js';
import { KnowledgeService } from './knowledge.service.js';

/**
 * Attachments of a knowledge document (resource type `knowledge_document`). Reading a file needs the document to be
 * visible to the caller (the same rule as reading the document) plus `file.read`; attaching needs
 * `knowledge.manage` on the document's scope plus `file.upload`. Every download re-evaluates this.
 */
export function knowledgeFileAuthorizer(knowledge: KnowledgeService): FileTargetAuthorizer {
  return {
    resourceType: 'knowledge_document',
    async authorizeRead(tx, actor, documentId) {
      const doc = await knowledge.loadVisible(tx, actor, documentId);
      authorize(
        actor.principal,
        'file.read',
        departmentResource(actor.organizationId, doc.departmentId),
      );
    },
    async authorizeUpload(tx, actor, documentId) {
      const doc = await knowledge.loadManageable(tx, actor, documentId);
      authorize(
        actor.principal,
        'file.upload',
        departmentResource(actor.organizationId, doc.departmentId),
      );
    },
  };
}
