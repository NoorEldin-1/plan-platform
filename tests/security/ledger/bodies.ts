/**
 * Body fields the schema-driven synthesizer cannot guess (cross-field rules, exact money, rich-text documents) but
 * that a request needs to get past validation to the tenant lookup. Merged over the synthesized body; `undefined`
 * drops a synthesized field. Keep these minimal: the point is to reach the lookup, not to exercise the feature.
 */
import { BUILTIN_PROCEDURES } from '@plan/validation';

type IdFor = (table: string) => string;

const DOC = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'security probe' }] }],
};

export const BODY_OVERRIDES: Readonly<Record<string, (idFor: IdFor) => Record<string, unknown>>> = {
  'PATCH /automation/workflows/{id}': () => ({ name: 'Security probe' }),
  'POST /mcp-tokens': () => ({ name: 'Security probe', scopes: ['read'], expiresInDays: 30 }),
  'PATCH /comments/{id}': () => ({ body: DOC }),
  'PATCH /chat/messages/{id}': () => ({ body: DOC }),
  'POST /chat/channels/{id}/messages': () => ({
    body: DOC,
    clientId: '7d0f3c1e-6a53-4c7e-9a86-0f4f1a2b3c4d',
    parentId: undefined,
    fileIds: undefined,
  }),
  'POST /chat/messages/{id}/reactions': () => ({ emoji: '👍' }),
  'POST /chat/channels/{id}/project-updates': () => ({ on: true }),
  'POST /notifications/push/subscriptions': () => ({
    endpoint: 'https://fcm.googleapis.com/fcm/send/security-probe',
    p256dh:
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }),
  'PATCH /organizations/{id}': () => ({ name: 'Security probe' }),
  'PATCH /projects/{id}/phases/{phaseId}': () => ({ name: 'Security probe' }),
  'PATCH /projects/{projectId}/custom-fields/{fieldId}': () => ({ label: 'Security probe' }),
  'PATCH /roles/{id}': () => ({ name: 'Security probe' }),
  'PATCH /tasks/{id}/checklist/{itemId}': () => ({ text: 'Security probe' }),
  'POST /approvals/templates/{id}/versions': (idFor) => ({
    definition: {
      exceptionOwner: { type: 'person', membershipId: idFor('memberships') },
      steps: [
        {
          key: 'manager',
          name: 'Manager',
          approvers: [{ type: 'person', membershipId: idFor('memberships') }],
        },
      ],
    },
  }),
  'POST /budget/lines/{id}/expenses': () => ({ amount: '10.00' }),
  'POST /memberships/{id}/grants': (idFor) => ({
    scopeType: 'department',
    scopeId: idFor('departments'),
  }),
  'POST /organizations/{orgId}/invitations': (idFor) => ({
    email: 'security-probe@example.com',
    roleId: idFor('roles'),
  }),
  'POST /projects/{projectId}/budget/lines': () => ({ name: 'Security probe', planned: '100.00' }),
  'POST /tasks/{id}/submit': () => ({ deliverableVersionIds: [], fileIds: [] }),
  'POST /projects/{id}/procedure/stages/{code}/reopen': () => ({ reason: 'Security probe' }),
  'POST /projects/{id}/procedure/gates/{code}/decision': () => ({ decision: 'approve' }),
  'POST /projects/{id}/environments': () => ({
    kind: 'staging',
    label: 'Security probe',
    url: 'https://probe.example.test',
  }),
  'POST /projects/{id}/profile/items': (idFor) => ({
    section: 'logic',
    title: 'Security probe',
    url: undefined,
    fileId: idFor('files'),
  }),
  'PATCH /projects/{id}/profile/items/{itemId}': () => ({
    title: 'Security probe',
    url: undefined,
    fileId: undefined,
  }),
  'PATCH /projects/{id}/environments/{envId}': () => ({ label: 'Security probe' }),
  'POST /projects/{id}/environments/{envId}/credentials': () => ({
    label: 'Security probe',
    username: 'probe',
    secret: 'probe-secret',
  }),
  'PATCH /projects/{id}/environments/{envId}/credentials/{credId}': () => ({
    label: 'Security probe',
  }),
  'POST /projects/{id}/procedure/stages': () => ({
    stages: [
      {
        name: 'Security probe',
        nameAr: 'Security probe',
        afterCode: 'S1',
        criteria: [{ text: 'Security probe', textAr: 'Security probe' }],
      },
    ],
  }),
  'POST /automation/workflows/describe': () => ({
    description: 'Security probe of the describe endpoint',
    timezone: 'UTC',
  }),
  'POST /projects/{id}/procedure/tailoring': () => ({
    actions: [{ kind: 'merge', from: 'S10', to: 'internal_demo' }],
    reason: 'Security probe',
  }),
  'PUT /projects/{id}/procedure/stages/{code}/outputs/{key}/link': () => ({
    linkKind: 'url',
    url: 'https://probe.example.com/security',
  }),
  'POST /procedure-templates/recommend': () => ({
    brief: 'A security probe brief for the procedure ranking',
  }),
  'PUT /procedure-templates/{id}/draft': () => ({ definition: BUILTIN_PROCEDURES.T1.definition }),
  'PUT /projects/{projectId}/client-access/shares': () => ({ audience: 'named' }),
};
