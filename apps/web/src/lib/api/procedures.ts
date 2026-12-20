import type { ProcedureDefinition, RoleKey } from '@plan/validation';
import type { OrgTransport } from './org';
import { makeCall } from './rest';

export type { ProcedureDefinition, RoleKey };

export interface ProcedureTemplateSummary {
  id: string;
  code: string;
  name: string;
  nameAr: string;
  description: string;
  builtIn: boolean;
  latestVersion: number;
  latestVersionId: string;
  hasDraft: boolean;
  copiedFromTemplateId: string | null;
}

export interface ProcedureTemplateDetail extends ProcedureTemplateSummary {
  definition: ProcedureDefinition;
  draft: ProcedureDefinition | null;
  versions: { version: number; publishedAt: string }[];
}

export interface RoleDefault {
  role: RoleKey;
  membershipId: string | null;
  teamId: string | null;
  label: string | null;
}

export interface RoleAssignmentInput {
  role: RoleKey;
  membershipId?: string | null;
  teamId?: string | null;
}

export interface ProceduresApi {
  listTemplates(): Promise<ProcedureTemplateSummary[]>;
  getTemplate(id: string): Promise<ProcedureTemplateDetail>;
  copyTemplate(id: string): Promise<ProcedureTemplateDetail>;
  saveDraft(id: string, definition: ProcedureDefinition): Promise<ProcedureTemplateDetail>;
  publish(id: string): Promise<ProcedureTemplateDetail>;
  getRoleDefaults(): Promise<RoleDefault[]>;
  setRoleDefaults(roles: RoleAssignmentInput[]): Promise<RoleDefault[]>;
}

const enc = encodeURIComponent;

/** The delivery procedure API (`/procedure-templates`, `/organization/procedure-roles`). The API authorizes. */
export function createHttpProceduresApi(transport: OrgTransport): ProceduresApi {
  const call = makeCall(transport);
  return {
    listTemplates: async () =>
      (await call<{ items: ProcedureTemplateSummary[] }>('GET', '/procedure-templates')).items,
    getTemplate: (id) => call('GET', `/procedure-templates/${enc(id)}`),
    copyTemplate: (id) => call('POST', `/procedure-templates/${enc(id)}/copy`, {}),
    saveDraft: (id, definition) =>
      call('PUT', `/procedure-templates/${enc(id)}/draft`, { definition }),
    publish: (id) => call('POST', `/procedure-templates/${enc(id)}/publish`, {}),
    getRoleDefaults: async () =>
      (await call<{ roles: RoleDefault[] }>('GET', '/organization/procedure-roles')).roles,
    setRoleDefaults: async (roles) =>
      (await call<{ roles: RoleDefault[] }>('PUT', '/organization/procedure-roles', { roles }))
        .roles,
  };
}
