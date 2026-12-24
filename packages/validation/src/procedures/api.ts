import { z } from 'zod';
import { PROFILE_SECTIONS, ROLE_KEYS, roleKey } from './definition.js';

const uuid = z.uuid();
const reason = z.string().trim().min(3).max(1000);

export const tailoringAction = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('merge'),
    from: z.string().trim().max(32),
    to: z.string().trim().max(32),
  }),
  z.object({
    kind: z.literal('add_hybrid_track'),
    fromCode: z.string().trim().max(32),
    tracks: z.array(z.string().trim().min(1).max(64)).max(10).default([]),
  }),
]);
export type TailoringActionInput = z.infer<typeof tailoringAction>;

export const procedureRoleAssignment = z
  .object({ role: roleKey, membershipId: uuid.nullish(), teamId: uuid.nullish() })
  .refine((r) => !(r.membershipId && r.teamId), { message: 'Pick a member or a team, not both' });
export type ProcedureRoleAssignment = z.infer<typeof procedureRoleAssignment>;

export const createProjectProcedure = z.object({
  templateId: uuid,
  recommendationId: uuid.optional(),
  chosenReason: reason,
  roles: z.array(procedureRoleAssignment).max(ROLE_KEYS.length).default([]),
  tailoring: z
    .array(z.object({ action: tailoringAction, reason }))
    .max(10)
    .default([]),
  hybridCodes: z.array(z.string().trim().max(32)).max(2).default([]),
});
export type CreateProjectProcedureInput = z.infer<typeof createProjectProcedure>;

/** Tailoring after creation (v1.2): merges only, decided through a change request. */
export const tailoringRequest = z.object({
  actions: z
    .array(
      z.object({
        kind: z.literal('merge'),
        from: z.string().trim().min(1).max(32),
        to: z.string().trim().min(1).max(32),
      }),
    )
    .min(1)
    .max(5),
  reason,
});
export type TailoringRequestInput = z.infer<typeof tailoringRequest>;

export const stageCommand = z.object({ reason: z.string().trim().max(1000).optional() });
export const reopenStage = z.object({ reason });

/** A decision on a gate from the project itself. Sending back needs a reason: it is shown on the stage that reopens. */
export const decideGate = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve') }),
  z.object({ decision: z.literal('send_back'), reason }),
]);
export type DecideGateInput = z.infer<typeof decideGate>;

export const linkOutput = z.discriminatedUnion('linkKind', [
  z.object({
    linkKind: z.literal('url'),
    url: z
      .url()
      .max(2000)
      .refine((u) => u.startsWith('https://'), { message: 'Only https:// links are allowed' }),
  }),
  z.object({ linkKind: z.literal('knowledge'), knowledgePageId: uuid }),
  z.object({ linkKind: z.literal('file'), fileId: uuid }),
]);
export type LinkOutputInput = z.infer<typeof linkOutput>;

export const recommendBody = z.object({ brief: z.string().trim().min(20).max(8000) });
export type RecommendBody = z.infer<typeof recommendBody>;

export const ENVIRONMENT_KINDS = ['staging', 'production', 'demo', 'docs', 'other'] as const;

export const environmentBody = z.object({
  kind: z.enum(ENVIRONMENT_KINDS),
  label: z.string().trim().min(1).max(120),
  url: z
    .url()
    .max(2000)
    .refine((u) => u.startsWith('https://'), { message: 'Only https:// links are allowed' }),
  requiresLogin: z.boolean().default(false),
  notes: z.string().trim().max(2000).default(''),
  position: z.number().int().min(0).max(1000).optional(),
});
export type EnvironmentBody = z.infer<typeof environmentBody>;
export const environmentPatch = environmentBody.partial();

const profileItemFields = z.object({
  section: z.enum(PROFILE_SECTIONS),
  title: z.string().trim().min(1).max(160),
  url: z
    .url()
    .max(2000)
    .refine((u) => u.startsWith('https://'), { message: 'Only https:// links are allowed' })
    .nullish(),
  /** A file of the project (its Files tab or its Studio). */
  fileId: uuid.nullish(),
  notes: z.string().trim().max(2000).optional(),
});
const oneLink = (v: { url?: string | null | undefined; fileId?: string | null | undefined }) =>
  !(v.url && v.fileId);
const ONE_LINK = { message: 'Give an address or a file, not both', path: ['fileId'] };
/** Material a person adds to a section of the project profile. */
export const profileItemBody = profileItemFields.refine(oneLink, ONE_LINK);
export type ProfileItemBody = z.infer<typeof profileItemBody>;
/** A new address replaces the file and the other way round. */
export const profileItemPatch = profileItemFields.partial().refine(oneLink, ONE_LINK);
export type ProfileItemPatch = z.infer<typeof profileItemPatch>;

export const credentialBody = z.object({
  label: z.string().trim().min(1).max(120),
  username: z.string().trim().max(200),
  secret: z.string().min(1).max(500),
});
export type CredentialBody = z.infer<typeof credentialBody>;
export const credentialPatch = credentialBody.partial();

export const roleDefaultsBody = z.object({
  roles: z.array(procedureRoleAssignment).max(ROLE_KEYS.length),
});
export type RoleDefaultsBody = z.infer<typeof roleDefaultsBody>;
