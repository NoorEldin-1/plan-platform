import { z } from 'zod';

/** Shared building blocks. */
export const uuid = z.uuid();
const name = z.string().trim().min(1, 'required').max(120);
const expectedUpdatedAt = z.iso.datetime({ offset: true });

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const LOCALES = ['en', 'ar'] as const;

/** Cursor pagination (stable sort is the server's job). */
export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(512).optional(),
  q: z.string().trim().max(120).optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

export const memberListQuery = listQuery.extend({
  status: z.enum(['active', 'suspended']).optional(),
  departmentId: uuid.optional(),
});
export type MemberListQuery = z.infer<typeof memberListQuery>;

// Organization ---------------------------------------------------------------

/** A new organization: the caller (an owner elsewhere) becomes its owner. */
export const createOrganization = z
  .object({
    name,
    defaultLocale: z.enum(LOCALES).optional(),
    timeZone: z.string().max(64).refine(isValidTimeZone, 'unknown IANA time zone').optional(),
  })
  .strict();
export type CreateOrganizationInput = z.infer<typeof createOrganization>;

export const updateOrganization = z
  .object({
    name: name.optional(),
    defaultLocale: z.enum(LOCALES).optional(),
    timeZone: z.string().max(64).refine(isValidTimeZone, 'unknown IANA time zone').optional(),
    expectedUpdatedAt,
  })
  .strict()
  .refine(
    (v) => v.name !== undefined || v.defaultLocale !== undefined || v.timeZone !== undefined,
    {
      message: 'at least one field must change',
    },
  );
export type UpdateOrganizationInput = z.infer<typeof updateOrganization>;

export const OWNERSHIP_CONFIRM_WORD = 'TRANSFER';
export const REMOVE_CONFIRM_WORD = 'REMOVE';

export const transferOwnership = z
  .object({
    successorMembershipId: uuid,
    confirm: z.literal(OWNERSHIP_CONFIRM_WORD),
    /** Optional role the previous owner keeps (must be a non-owner role). */
    demoteToRoleId: uuid.optional(),
  })
  .strict();
export type TransferOwnershipInput = z.infer<typeof transferOwnership>;

// Departments / teams ----------------------------------------------------------

export const createDepartment = z
  .object({
    name,
    parentId: uuid.nullable().optional(),
    managerMembershipId: uuid.nullable().optional(),
  })
  .strict();
export type CreateDepartmentInput = z.infer<typeof createDepartment>;

export const updateDepartment = z
  .object({
    name: name.optional(),
    parentId: uuid.nullable().optional(),
    managerMembershipId: uuid.nullable().optional(),
    expectedUpdatedAt,
  })
  .strict();
export type UpdateDepartmentInput = z.infer<typeof updateDepartment>;

export const createTeam = z.object({ name, departmentId: uuid.nullable().optional() }).strict();
export type CreateTeamInput = z.infer<typeof createTeam>;

export const updateTeam = z
  .object({ name: name.optional(), departmentId: uuid.nullable().optional(), expectedUpdatedAt })
  .strict();
export type UpdateTeamInput = z.infer<typeof updateTeam>;

// Members ----------------------------------------------------------------------

export const updateMember = z.object({ departmentId: uuid.nullable(), expectedUpdatedAt }).strict();
export type UpdateMemberInput = z.infer<typeof updateMember>;

export const memberAction = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export type MemberActionInput = z.infer<typeof memberAction>;

// Roles / grants -----------------------------------------------------------------

const permissionKeys = z
  .array(z.string().regex(/^[a-z_]+\.[a-z_]+$/, 'invalid permission key'))
  .max(200)
  .transform((keys) => [...new Set(keys)]);

export const createRole = z.object({ name, permissions: permissionKeys }).strict();
export type CreateRoleInput = z.infer<typeof createRole>;

export const updateRole = z
  .object({ name: name.optional(), permissions: permissionKeys.optional(), expectedUpdatedAt })
  .strict()
  .refine((v) => v.name !== undefined || v.permissions !== undefined, {
    message: 'at least one field must change',
  });
export type UpdateRoleInput = z.infer<typeof updateRole>;

export const GRANT_SCOPE_TYPES = ['organization', 'workspace', 'department', 'project'] as const;

export const createGrant = z
  .object({
    roleId: uuid,
    scopeType: z.enum(GRANT_SCOPE_TYPES),
    scopeId: uuid.nullable().optional(),
  })
  .strict()
  .refine((v) => (v.scopeType === 'organization' ? v.scopeId == null : v.scopeId != null), {
    message:
      'scopeId is required for workspace/department/project scope and forbidden for organization scope',
    path: ['scopeId'],
  });
export type CreateGrantInput = z.infer<typeof createGrant>;
