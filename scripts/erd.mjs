#!/usr/bin/env node
// Generates docs/erd.md from packages/database/prisma/schema.prisma (the schema is authoritative).
//
//   node scripts/erd.mjs          write docs/erd.md
//   node scripts/erd.mjs --check  fail when docs/erd.md is out of date
//
// packages/database/src/erd.drift.test.ts runs the same generator in the unit suite, so a new table or column cannot ship
// without the diagram being regenerated.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA = join(root, 'packages/database/prisma/schema.prisma');
const OUT = join(root, 'docs/erd.md');

/** Which section each table belongs to (by Prisma model name). */
const SECTIONS = [
  [
    'Identity, organizations and access (Phase 1)',
    [
      'User',
      'Permission',
      'Organization',
      'Workspace',
      'Department',
      'Team',
      'Membership',
      'Role',
      'RolePermission',
      'MembershipRoleGrant',
      'Invitation',
      'AuditLog',
      'OutboxEvent',
      'IdempotencyKey',
    ],
  ],
  [
    'Projects (2.1)',
    ['Project', 'ProjectMember', 'ProjectPhase', 'Milestone', 'Deliverable', 'ProjectTemplate'],
  ],
  [
    'Tasks, dependencies and the task state machine (2.2, 2.3, 2.4)',
    [
      'ProjectTaskCounter',
      'Task',
      'TaskChecklistItem',
      'TaskAssignee',
      'CustomFieldDefinition',
      'TaskDependency',
      'TaskStatusHistory',
      'TaskSubmission',
      'TaskSubmissionItem',
    ],
  ],
  [
    'Approval engine (2.9)',
    [
      'ApprovalTemplate',
      'ApprovalTemplateVersion',
      'ApprovalRequest',
      'ApprovalRequestStep',
      'ApprovalStepApprover',
      'ApprovalDecision',
      'ApprovalDelegation',
    ],
  ],
  [
    'Files and comments (2.7, 2.8)',
    ['StoredFile', 'DeliverableVersion', 'Comment', 'CommentRevision', 'CommentMention'],
  ],
  ['Notifications (2.11)', ['Notification', 'NotificationPreference', 'NotificationDelivery']],
  ['Time tracking (3.8)', ['TimeEntry', 'TimeEntryRevision']],
  ['Timesheets (3.9)', ['Timesheet', 'TimesheetEvent', 'TimesheetSettings']],
  [
    'Planning: sprints, risks, change requests, budget, saved views (2.5, 2.6)',
    [
      'Sprint',
      'SprintTaskEvent',
      'Risk',
      'ChangeRequest',
      'ProjectBudgetSettings',
      'BudgetLine',
      'BudgetExpense',
      'SavedView',
      'TaskTemplate',
      'TaskTemplateOccurrence',
    ],
  ],
  [
    'Social accounts and connectors (task 3.4)',
    [
      'SocialAccount',
      'SocialOauthTransaction',
      'SocialPublishAttempt',
      'SocialAccountLock',
      'SocialMetric',
      'SocialMetricPull',
      'SocialInboxItem',
      'SocialInboxPull',
      'CompetitorProfile',
      'CompetitorSnapshot',
    ],
  ],
  [
    'Goals and knowledge base (3.13)',
    [
      'Objective',
      'ObjectiveProject',
      'KeyResult',
      'KeyResultCheckIn',
      'KnowledgeFolder',
      'KnowledgeDocument',
    ],
  ],
  ['Studio: brands and campaigns (3.1)', ['Brand', 'BrandMember', 'Campaign']],
  [
    'Studio: content and media library (3.2)',
    [
      'MediaAsset',
      'MediaAssetVersion',
      'ContentIdea',
      'ContentPost',
      'ContentVariant',
      'ContentMediaRef',
      'ContentVersion',
      'ContentApprovalSetting',
      'ContentApprovalFile',
    ],
  ],
  [
    'Studio: monthly content plan',
    [
      'ContentPlanPost',
      'ContentPlanChannel',
      'ContentPlanIdea',
      'ContentPlanImport',
      'ContentPlanImportRow',
      'OneOsConnection',
    ],
  ],
  ['Client portal (3.11)', ['ClientAccessGrant', 'ClientShare', 'ClientShareRecipient']],
  [
    'Reports and exports (3.12)',
    ['ExportJob', 'ReportSchedule', 'ReportScheduleRecipient', 'ReportScheduleRun'],
  ],
  [
    'Capacity and workload (3.10)',
    ['WorkSchedule', 'ScheduleAssignment', 'Holiday', 'LeaveEntry', 'Allocation'],
  ],
  [
    'Studio: scheduling and publishing jobs (3.6)',
    ['PublishingSchedule', 'PublishingJob', 'PublishingJobEvent'],
  ],
  ['AI gateway (4.3)', ['AiPolicy', 'AiUsage']],
  ['Tenant settings and feature flags (4.6a)', ['TenantSettings', 'TenantFeatureFlag']],
  [
    'Workflow automation (4.1)',
    [
      'Workflow',
      'WorkflowVersion',
      'WorkflowRun',
      'WorkflowAction',
      'WebhookHook',
      'WebhookReceipt',
      'AutomationDestination',
    ],
  ],
  ['Support access (4.8a)', ['SupportAccessGrant']],
  ['MCP server (v1.3)', ['McpToken', 'McpActionApproval', 'McpConnection']],
  ['Legal holds (fix wave 2)', ['LegalHold']],
  ['Daily reports and summaries (fix wave 2)', ['DailyReport', 'DailySummaryRun']],
  ['AI features: proposals and retrieval (4.4)', ['AiProposal', 'Embedding', 'AiIndexQueue']],
  [
    'Built-in chat',
    [
      'ChatChannel',
      'ChatChannelMember',
      'ChatMessage',
      'ChatMessageRevision',
      'ChatMention',
      'ChatReaction',
      'ChatAttachment',
      'ChatTaskLink',
      'PushSubscription',
    ],
  ],
  ['Plan Assistant (agent)', ['AiConversation', 'AiConversationMessage', 'AiPendingAction']],
  [
    'Delivery procedure and project profile (v1.2)',
    [
      'ProcedureTemplate',
      'ProcedureTemplateVersion',
      'OrgRoleDefault',
      'ProjectRole',
      'ProjectStage',
      'StageCriterion',
      'StageOutput',
      'TailoringLog',
      'TemplateRecommendation',
      'ProjectEnvironment',
      'ProjectProfileItem',
      'EnvironmentCredential',
    ],
  ],
];

const SCALAR = {
  String: 'text',
  Int: 'int',
  BigInt: 'bigint',
  Boolean: 'boolean',
  DateTime: 'timestamptz',
  Json: 'jsonb',
  Decimal: 'numeric',
  Float: 'float',
};

export function parseSchema(text) {
  const enums = new Set([...text.matchAll(/^enum (\w+) \{/gm)].map((m) => m[1]));
  const models = [...text.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map((m) => {
    const name = m[1];
    const lines = m[2].split('\n').map((l) => l.trim());
    const table = /@@map\("(\w+)"\)/.exec(m[2])?.[1] ?? name;
    const columns = [];
    const edges = [];
    for (const line of lines) {
      if (!line || line.startsWith('//') || line.startsWith('@@')) continue;
      const f = /^(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$/.exec(line);
      if (!f) continue;
      const [, field, type, list, , rest] = f;
      const rel = /@relation\([^)]*fields:\s*\[([^\]]*)\]/.exec(rest);
      if (rel) {
        edges.push({ target: type, via: rel[1].split(',').map((x) => x.trim()) });
        continue;
      }
      if (list || (!SCALAR[type] && !enums.has(type))) continue; // back-reference side of a relation
      const map = /@map\("(\w+)"\)/.exec(rest)?.[1] ?? field;
      let sql = enums.has(type) ? type : SCALAR[type];
      if (/@db\.Uuid/.test(rest)) sql = 'uuid';
      else if (/@db\.Date\b/.test(rest)) sql = 'date';
      else if (/@db\.Citext/i.test(rest)) sql = 'citext';
      columns.push({
        field,
        name: map,
        type: sql,
        pk: /@id\b/.test(rest),
        nullable: /\?/.test(`${type}${f[4] ?? ''}`),
      });
    }
    return { name, table, columns, edges };
  });
  return { models };
}

export function renderErd(source) {
  const text = source.replace(/\r\n/g, '\n');
  const { models } = parseSchema(text);
  const byName = new Map(models.map((m) => [m.name, m]));
  const covered = new Set(SECTIONS.flatMap(([, names]) => names));
  const missing = models.filter((m) => !covered.has(m.name)).map((m) => m.name);
  if (missing.length)
    throw new Error(`scripts/erd.mjs: models without a section: ${missing.join(', ')}`);
  const out = [];
  out.push('# Entity Relationship Diagram');
  out.push('');
  out.push(
    '> Generated by `node scripts/erd.mjs` from `packages/database/prisma/schema.prisma` (authoritative). Do not edit by hand: `packages/database/src/erd.drift.test.ts` fails when this file is stale.',
  );
  out.push('');
  out.push(
    'Global tables: `users`, `permissions`. Every other table carries `organization_id` with row-level security (FORCE RLS; the runtime role `plan_app` only sees its own tenant). Foreign keys between tenant tables are composite `(organization_id, id)`, so a row can never point into another tenant. Roles may be system-defined (organization_id null, read-only) or organization-defined.',
  );
  out.push('');
  for (const [title, names] of SECTIONS) {
    const section = names.map((n) => byName.get(n)).filter(Boolean);
    out.push(`## ${title}`, '', '```mermaid', 'erDiagram');
    const seen = new Set();
    for (const m of section)
      for (const e of m.edges) {
        const target = byName.get(e.target);
        if (!target) continue;
        const fk = e.via
          .filter((v) => v !== 'organizationId')
          .map((v) => m.columns.find((c) => c.field === v)?.name ?? v);
        const key = `${target.table}|${m.table}|${fk.join(',')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const optional = m.columns.some(
          (c) => e.via.includes(c.field) && c.field !== 'organizationId' && c.nullable,
        );
        out.push(
          `  ${target.table} ||--${optional ? 'o{' : 'o{'} ${m.table} : "${fk.join(', ') || 'organization_id'}"`,
        );
      }
    for (const m of section) {
      out.push(`  ${m.table} {`);
      const fkCols = new Set(
        m.edges.flatMap((e) => e.via).map((v) => m.columns.find((c) => c.field === v)?.name),
      );
      for (const c of m.columns)
        out.push(
          `    ${c.type} ${c.name}${c.pk ? ' PK' : fkCols.has(c.name) ? ' FK' : ''}${c.nullable ? ' "nullable"' : ''}`,
        );
      out.push('  }');
    }
    out.push('```', '');
  }
  out.push(
    '## Notes',
    '',
    '- `scope_type` of a grant is one of organization, workspace, department, project, resource.',
    '- `audit_logs`, `task_status_history`, `task_submissions`, `task_submission_items`, `approval_decisions` and `sprint_task_events` are append-only for the runtime role (no UPDATE/DELETE grant, enforced by the database).',
    '- Archived projects are read-only at the database: triggers refuse writes to the project and its children.',
    '- Task dependencies are acyclic: an advisory lock plus a trigger reject any link that would close a cycle, however the writes race.',
    '- Money columns are exact `numeric` (never floating point).',
    '',
  );
  return out.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = renderErd(readFileSync(SCHEMA, 'utf8'));
  if (process.argv.includes('--check')) {
    const current = existsSync(OUT) ? readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== text) {
      console.error('docs/erd.md is out of date: run `node scripts/erd.mjs`');
      process.exit(1);
    }
    console.log('docs/erd.md is up to date');
  } else {
    writeFileSync(OUT, text);
    console.log('wrote docs/erd.md');
  }
}
