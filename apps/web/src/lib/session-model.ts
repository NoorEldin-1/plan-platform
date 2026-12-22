import type { FeatureFlagKey } from '@plan/types';

/** Session contract shared by server and client code. Task 1.7 must keep this shape (or migrate callers). */

export type RoleId =
  'owner' | 'executive' | 'manager' | 'lead' | 'employee' | 'marketing' | 'publisher' | 'client';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  title: string;
  initials: string;
  color: string;
}

export interface SessionOrganization {
  id: string;
  name: string;
  initials: string;
  color: string;
  members: number;
  status: 'active' | 'suspended';
  roleLabel: string;
  /** ISO timestamp; unknown for real organizations until last-used tracking exists. */
  lastUsed?: string;
  suspendedReason?: string;
}

export interface Session {
  /** True while identity is the 1.11 mock (role preview enabled). */
  mock: boolean;
  user: SessionUser;
  organization: SessionOrganization;
  organizations: SessionOrganization[];
  role: RoleId;
  roleLabel: string;
  /** Selectable roles for the role-preview menu (mock only). */
  roles: { id: RoleId; label: string }[];
  /** Permission keys granted in the current organization ('*' = everything). */
  permissions: string[];
  /** Feature flags that are on for the current organization (hidden navigation; the API enforces them). */
  featureFlags: FeatureFlagKey[];
  /** Per-session token for state-changing requests (real sessions only; see lib/auth/csrf.ts). */
  csrfToken?: string;
}

/** Who is signed in and which organizations they can pick from (no organization chosen yet). */
export interface IdentityContext {
  mock: boolean;
  user: SessionUser;
  organizations: SessionOrganization[];
  /** Organization the user last chose, when still valid. */
  currentId: string | null;
  isOwner: boolean;
  csrfToken?: string;
}

type Pair = { en: string; ar: string };

export const MOCK_ROLES: { id: RoleId; label: Pair; permissions: string[] }[] = [
  { id: 'owner', label: { en: 'Owner', ar: 'المالك' }, permissions: ['*'] },
  {
    id: 'executive',
    label: { en: 'CEO / Executive', ar: 'المدير التنفيذي' },
    permissions: [
      'report.read',
      'report.export',
      'audit.read',
      'approval.read',
      'approval.decide',
      'project.read',
      'ai.use',
      'workload.read',
      'studio.read',
      'file.read',
      'org.read',
    ],
  },
  {
    id: 'manager',
    label: { en: 'Project Manager', ar: 'مدير مشروع' },
    permissions: [
      'project.read',
      'ai.use',
      'project.manage',
      'project.create',
      'project.update',
      'project.archive',
      'project.deliver',
      'project.manage_members',
      'task.read',
      'task.assign',
      'task.update',
      'approval.decide',
      'report.read',
      'time.log',
      'timesheet.submit',
      'workload.read',
      'timesheet.approve',
      'member.invite',
      'approval.read',
      'studio.read',
      'file.read',
      'org.read',
    ],
  },
  {
    id: 'lead',
    label: { en: 'Team Lead / QA', ar: 'قائد فريق / جودة' },
    permissions: [
      'project.read',
      'ai.use',
      'task.read',
      'task.assign',
      'task.review',
      'task.update',
      'approval.read',
      'approval.decide',
      'time.log',
      'timesheet.submit',
      'content.create',
      'studio.read',
      'file.read',
    ],
  },
  {
    id: 'employee',
    label: { en: 'Employee', ar: 'موظف' },
    permissions: [
      'project.read',
      'ai.use',
      'task.read',
      'task.update',
      'task.submit',
      'time.log',
      'timesheet.submit',
      'approval.read',
    ],
  },
  {
    id: 'marketing',
    label: { en: 'Marketing Manager', ar: 'مدير التسويق' },
    permissions: [
      'project.read',
      'ai.use',
      'task.read',
      'task.update',
      'brand.manage',
      'content.approve',
      'content.create',
      'campaign.manage',
      'report.read',
      'time.log',
      'timesheet.submit',
      'approval.read',
      'approval.decide',
      'studio.read',
      'file.read',
    ],
  },
  {
    id: 'publisher',
    label: { en: 'Creator / Publisher', ar: 'صانع محتوى / ناشر' },
    permissions: [
      'project.read',
      'ai.use',
      'task.read',
      'task.update',
      'content.create',
      'social.publish',
      'time.log',
      'timesheet.submit',
      'approval.read',
      'studio.read',
      'file.read',
    ],
  },
  {
    id: 'client',
    label: { en: 'Client / Guest', ar: 'عميل / ضيف' },
    permissions: ['portal.read', 'portal.decide'],
  },
];

const C = [
  '#111111',
  '#2563EB',
  '#7C3AED',
  '#0F766E',
  '#B45309',
  '#DB2777',
  '#4B5563',
  '#15803D',
] as const;

export const MOCK_USERS: Record<
  RoleId,
  { id: string; name: Pair; title: Pair; initials: string; email: string; color: string }
> = {
  owner: {
    id: 'u9',
    name: { en: 'Yusuf Kamal', ar: 'يوسف كمال' },
    title: { en: 'Owner', ar: 'المالك' },
    initials: 'YK',
    email: 'yusuf@nile.agency',
    color: C[7],
  },
  executive: {
    id: 'u4',
    name: { en: 'Mona Hassan', ar: 'منى حسن' },
    title: { en: 'CEO', ar: 'المدير التنفيذي' },
    initials: 'MH',
    email: 'mona@nile.agency',
    color: C[3],
  },
  manager: {
    id: 'u1',
    name: { en: 'Roger Hummer', ar: 'روجر هامر' },
    title: { en: 'Project Manager', ar: 'مدير مشروع' },
    initials: 'RH',
    email: 'roger@nile.agency',
    color: C[0],
  },
  lead: {
    id: 'u5',
    name: { en: 'John Carter', ar: 'جون كارتر' },
    title: { en: 'QA Lead', ar: 'قائد الجودة' },
    initials: 'JC',
    email: 'john@nile.agency',
    color: C[4],
  },
  employee: {
    id: 'u2',
    name: { en: 'Sarah Lee', ar: 'سارة لي' },
    title: { en: 'Product Designer', ar: 'مصممة منتجات' },
    initials: 'SL',
    email: 'sarah@nile.agency',
    color: C[1],
  },
  marketing: {
    id: 'u6',
    name: { en: 'Layla Nasser', ar: 'ليلى ناصر' },
    title: { en: 'Marketing Manager', ar: 'مديرة التسويق' },
    initials: 'LN',
    email: 'layla@nile.agency',
    color: C[5],
  },
  publisher: {
    id: 'u7',
    name: { en: 'Karim Adel', ar: 'كريم عادل' },
    title: { en: 'Content Creator', ar: 'صانع محتوى' },
    initials: 'KA',
    email: 'karim@nile.agency',
    color: C[6],
  },
  client: {
    id: 'u10',
    name: { en: 'Hana Brooks', ar: 'هناء بروكس' },
    title: { en: 'Client — Atlas', ar: 'عميل — أطلس' },
    initials: 'HB',
    email: 'hana@client.com',
    color: C[2],
  },
};

export const MOCK_ORGS: {
  id: string;
  name: Pair;
  initials: string;
  color: string;
  members: number;
  status: 'active' | 'suspended';
  roleLabel: Pair;
  lastUsed: string;
  suspendedReason?: Pair;
}[] = [
  {
    id: 'org-a',
    name: { en: 'Nile Digital Agency', ar: 'وكالة النيل الرقمية' },
    initials: 'ND',
    color: '#111111',
    members: 48,
    status: 'active',
    roleLabel: { en: 'Project Manager', ar: 'مدير مشروع' },
    lastUsed: '2026-12-10T08:12:00Z',
  },
  {
    id: 'org-b',
    name: { en: 'Atlas Retail Group', ar: 'مجموعة أطلس للتجزئة' },
    initials: 'AR',
    color: '#2563EB',
    members: 112,
    status: 'active',
    roleLabel: { en: 'Employee', ar: 'موظف' },
    lastUsed: '2026-12-02T10:00:00Z',
  },
  {
    id: 'org-x',
    name: { en: 'Cedar Logistics', ar: 'سيدار للوجستيات' },
    initials: 'CL',
    color: '#B45309',
    members: 23,
    status: 'suspended',
    roleLabel: { en: 'Employee', ar: 'موظف' },
    lastUsed: '2026-11-28T10:00:00Z',
    suspendedReason: {
      en: 'Your membership was suspended by an owner on Dec 2, 2026.',
      ar: 'أوقف مالك المؤسسة عضويتك بتاريخ 2 ديسمبر 2026.',
    },
  },
];
