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
  descriptionAr: string;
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

export interface ProcedureStage {
  id: string;
  code: string;
  kind: 'stage' | 'gate';
  phaseId: string;
  name: string;
  nameAr: string;
  position: number;
  weight: number;
  ownerRole: string;
  assigneeMembershipId: string | null;
  status: string;
  approvalMode: string | null;
  approvalRequestId: string | null;
  mergedIntoCode: string | null;
  reopenReason: string | null;
  rejectionReason: string | null;
  startedAt: string | null;
  completedAt: string | null;
  completedByMembershipId: string | null;
  missing: string[];
  blockedBy: string | null;
  /** The caller may work on this stage (owner role holder, assignee or project manager). */
  canAct: boolean;
  /** Gates: the caller may approve it or send it back now. */
  canDecide: boolean;
  /** Gates: the caller finished work in its phase, so somebody else must decide. */
  waitingForOther: boolean;
  /** Gates: it waits and nobody is asked to approve it now. */
  noApprover: boolean;
  /** Gates: the caller may open the approval request itself. */
  canOpenApproval: boolean;
  criteria: { key: string; text: string; textAr: string; checked: boolean }[];
  outputs: {
    key: string;
    name: string;
    nameAr: string;
    required: boolean;
    linkKind: string | null;
    url: string | null;
    knowledgeDocumentId: string | null;
    fileId: string | null;
    /** The title of the linked page or the name of the linked file. */
    linkTitle: string | null;
  }[];
}

export type GateDecision = { decision: 'approve' } | { decision: 'send_back'; reason: string };

export interface ProcedureProgress {
  progress: number;
  cap: number;
  statusLine: { en: string; ar: string };
  currentStage: { code: string; name: string; nameAr: string; track: string | null } | null;
  nextStage: { code: string; name: string; nameAr: string } | null;
  tracks: { track: string; closed: number; total: number }[];
  blockers: string[];
}

export interface ProjectProcedure {
  projectId: string;
  primaryCode: string | null;
  hybridCodes: string[];
  phases: { id: string; name: string; nameAr: string | null; position: number }[];
  stages: ProcedureStage[];
  roles: { role: string; membershipId: string | null; teamId: string | null }[];
  tailoring: { id: string; action: string; payload: unknown; reason: string; createdAt: string }[];
  progress: ProcedureProgress;
  can: { work: boolean; manage: boolean };
}

export type OutputLink =
  | { linkKind: 'url'; url: string }
  | { linkKind: 'knowledge'; knowledgePageId: string }
  | { linkKind: 'file'; fileId: string };

export interface Recommendation {
  recommendationId: string;
  source: 'ai' | 'rules';
  ranking: {
    code: string;
    name: string;
    nameAr: string;
    templateId: string;
    score: number;
    reasons: string[];
    tailoring: string[];
  }[];
  noStrongFit: boolean;
  hybrid?: [string, string];
}

/** What the starter plan added; zeros mean the project already had its own. */
export interface StarterPlanResult {
  tasks: number;
  risks: number;
  sprints: number;
  milestones: number;
}

export interface NewStage {
  name: string;
  nameAr: string;
  /** The stage it comes right after. */
  afterCode: string;
  ownerRole: RoleKey;
  criteria: { text: string; textAr: string }[];
  outputs: { name: string; nameAr: string; required: boolean }[];
  tasks: string[];
}

export interface StageSuggestion extends NewStage {
  reason: string;
}

export interface StageSuggestions {
  source: 'ai' | 'rules';
  items: StageSuggestion[];
  /** Stages a new one may follow. */
  places: string[];
}

export interface ProceduresApi {
  listTemplates(): Promise<ProcedureTemplateSummary[]>;
  getTemplate(id: string): Promise<ProcedureTemplateDetail>;
  copyTemplate(id: string): Promise<ProcedureTemplateDetail>;
  saveDraft(id: string, definition: ProcedureDefinition): Promise<ProcedureTemplateDetail>;
  publish(id: string): Promise<ProcedureTemplateDetail>;
  getRoleDefaults(): Promise<RoleDefault[]>;
  setRoleDefaults(roles: RoleAssignmentInput[]): Promise<RoleDefault[]>;
  recommend(brief: string, locale: 'en' | 'ar'): Promise<Recommendation>;
  getProjectProcedure(projectId: string): Promise<ProjectProcedure>;
  applyStarterPlan(projectId: string, locale: 'en' | 'ar'): Promise<StarterPlanResult>;
  suggestStages(projectId: string, locale: 'en' | 'ar', prompt?: string): Promise<StageSuggestions>;
  addStages(projectId: string, stages: NewStage[]): Promise<ProjectProcedure>;
  stageCommand(
    projectId: string,
    code: string,
    command: 'start' | 'complete',
  ): Promise<ProjectProcedure>;
  setCriterion(
    projectId: string,
    code: string,
    key: string,
    checked: boolean,
  ): Promise<ProjectProcedure>;
  linkOutput(
    projectId: string,
    code: string,
    key: string,
    link: OutputLink,
  ): Promise<ProjectProcedure>;
  unlinkOutput(projectId: string, code: string, key: string): Promise<ProjectProcedure>;
  reopenStage(projectId: string, code: string, reason: string): Promise<ProjectProcedure>;
  decideGate(projectId: string, code: string, decision: GateDecision): Promise<ProjectProcedure>;
  requestTailoring(
    projectId: string,
    actions: TailoringMerge[],
    reason: string,
  ): Promise<TailoringRequestResult>;
  getProfile(projectId: string): Promise<ProjectProfile>;
  createProfileItem(projectId: string, body: ProfileItemInput): Promise<ProfileItem>;
  updateProfileItem(
    projectId: string,
    itemId: string,
    body: ProfileItemInput,
  ): Promise<ProfileItem>;
  deleteProfileItem(projectId: string, itemId: string): Promise<void>;
  createEnvironment(projectId: string, body: EnvironmentInput): Promise<ProjectEnvironment>;
  updateEnvironment(
    projectId: string,
    envId: string,
    body: Partial<EnvironmentInput>,
  ): Promise<ProjectEnvironment>;
  deleteEnvironment(projectId: string, envId: string): Promise<void>;
  createCredential(
    projectId: string,
    envId: string,
    body: CredentialInput,
  ): Promise<EnvironmentCredential>;
  deleteCredential(projectId: string, envId: string, credId: string): Promise<void>;
  revealCredential(projectId: string, envId: string, credId: string): Promise<{ secret: string }>;
}

export type EnvironmentKind = 'staging' | 'production' | 'demo' | 'docs' | 'other';

/** A test account: the secret is never listed, only revealed one at a time (audited). */
export interface EnvironmentCredential {
  id: string;
  label: string;
  username: string;
  updatedAt: string;
}

export interface ProjectEnvironment {
  id: string;
  kind: EnvironmentKind;
  label: string;
  url: string;
  requiresLogin: boolean;
  notes: string;
  position: number;
  credentials: EnvironmentCredential[];
}

export interface EnvironmentInput {
  kind: EnvironmentKind;
  label: string;
  url: string;
  requiresLogin: boolean;
  notes: string;
}

export interface CredentialInput {
  label: string;
  username: string;
  secret: string;
}

export type ProfileSection = 'structure' | 'logic' | 'environments' | 'marketing';

/** What the form for a manual item sends: at most one of `url` and `fileId`. */
export interface ProfileItemInput {
  section: ProfileSection;
  title: string;
  url: string | null;
  fileId: string | null;
  notes: string;
}

/** Something in a profile section: a linked output of a stage, or an item a person added. */
export interface ProfileItem {
  source: 'stage' | 'manual';
  /** Set on manual items. */
  id: string | null;
  notes: string;
  stageCode: string | null;
  stageName: string | null;
  stageNameAr: string | null;
  key: string;
  name: string;
  nameAr: string;
  linkKind: 'url' | 'knowledge' | 'file' | null;
  url: string | null;
  knowledge: { id: string; title: string } | null;
  file: {
    id: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    usable: boolean;
  } | null;
}

export interface ProjectProfile {
  projectId: string;
  /** `marketing`: a marketing member outside the project sees the marketing section only. */
  access: 'full' | 'marketing';
  environments: ProjectEnvironment[];
  sections: Record<ProfileSection, ProfileItem[]>;
  can: { manage: boolean; reveal: boolean };
}

/** A merge requested after creation (S4 into S3, S10 into an internal demo). */
export interface TailoringMerge {
  kind: 'merge';
  from: string;
  to: string;
}

/** The change request a tailoring request became; the procedure changes when it is approved. */
export interface TailoringRequestResult {
  changeRequestId: string;
  status: string;
  approvalRequestId: string | null;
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
    recommend: (brief, locale) => call('POST', '/procedure-templates/recommend', { brief, locale }),
    getProjectProcedure: (projectId) => call('GET', `/projects/${enc(projectId)}/procedure`),
    applyStarterPlan: (projectId, locale) =>
      call('POST', `/projects/${enc(projectId)}/procedure/starter-plan`, { locale }),
    suggestStages: (projectId, locale, prompt) =>
      call('POST', `/projects/${enc(projectId)}/procedure/stage-suggestions`, {
        locale,
        ...(prompt ? { prompt } : {}),
      }),
    addStages: (projectId, stages) =>
      call('POST', `/projects/${enc(projectId)}/procedure/stages`, { stages }),
    stageCommand: (projectId, code, command) =>
      call('POST', `/projects/${enc(projectId)}/procedure/stages/${enc(code)}/${command}`, {}),
    setCriterion: (projectId, code, key, checked) =>
      call(
        'POST',
        `/projects/${enc(projectId)}/procedure/stages/${enc(code)}/criteria/${enc(key)}/${checked ? 'check' : 'uncheck'}`,
        {},
      ),
    linkOutput: (projectId, code, key, link) =>
      call(
        'PUT',
        `/projects/${enc(projectId)}/procedure/stages/${enc(code)}/outputs/${enc(key)}/link`,
        link,
      ),
    unlinkOutput: (projectId, code, key) =>
      call(
        'DELETE',
        `/projects/${enc(projectId)}/procedure/stages/${enc(code)}/outputs/${enc(key)}/link`,
      ),
    reopenStage: (projectId, code, reason) =>
      call('POST', `/projects/${enc(projectId)}/procedure/stages/${enc(code)}/reopen`, { reason }),
    decideGate: (projectId, code, decision) =>
      call('POST', `/projects/${enc(projectId)}/procedure/gates/${enc(code)}/decision`, decision),
    requestTailoring: (projectId, actions, reason) =>
      call('POST', `/projects/${enc(projectId)}/procedure/tailoring`, { actions, reason }),
    getProfile: (projectId) => call('GET', `/projects/${enc(projectId)}/profile`),
    createProfileItem: (projectId, body) =>
      call('POST', `/projects/${enc(projectId)}/profile/items`, body),
    updateProfileItem: (projectId, itemId, body) =>
      call('PATCH', `/projects/${enc(projectId)}/profile/items/${enc(itemId)}`, body),
    deleteProfileItem: async (projectId, itemId) => {
      await call('DELETE', `/projects/${enc(projectId)}/profile/items/${enc(itemId)}`);
    },
    createEnvironment: (projectId, body) =>
      call('POST', `/projects/${enc(projectId)}/environments`, body),
    updateEnvironment: (projectId, envId, body) =>
      call('PATCH', `/projects/${enc(projectId)}/environments/${enc(envId)}`, body),
    deleteEnvironment: async (projectId, envId) => {
      await call('DELETE', `/projects/${enc(projectId)}/environments/${enc(envId)}`);
    },
    createCredential: (projectId, envId, body) =>
      call('POST', `/projects/${enc(projectId)}/environments/${enc(envId)}/credentials`, body),
    deleteCredential: async (projectId, envId, credId) => {
      await call(
        'DELETE',
        `/projects/${enc(projectId)}/environments/${enc(envId)}/credentials/${enc(credId)}`,
      );
    },
    revealCredential: (projectId, envId, credId) =>
      call(
        'POST',
        `/projects/${enc(projectId)}/environments/${enc(envId)}/credentials/${enc(credId)}/reveal`,
        {},
      ),
  };
}
