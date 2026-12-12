/**
 * DEV TOOLS ONLY (see lib/dev-tools.ts): the mock session has no approval engine behind it, so every list is empty
 * and every lookup is "not found". It keeps the screens renderable under dev tools; real behavior is covered by the
 * real-stack E2E.
 */
import type { ApprovalsApi } from './approvals';
import { OrgApiError } from './org';

const empty = async () => ({ items: [], nextCursor: null });
const missing = async (): Promise<never> => {
  throw new OrgApiError(404, 'NOT_FOUND', 'Not found in the mock session');
};

export function createEmptyApprovalsApi(): ApprovalsApi {
  return {
    listTemplates: empty,
    getTemplate: missing,
    createTemplate: missing,
    createTemplateVersion: missing,
    archiveTemplate: missing,
    listRequests: empty,
    getRequest: missing,
    submitRequest: missing,
    decide: missing,
    cancelRequest: missing,
    inbox: empty,
    listDelegations: empty,
    createDelegation: missing,
    revokeDelegation: missing,
  };
}
