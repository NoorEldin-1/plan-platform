/** Placeholder content for the dashboard until the projects/approvals modules land (Phase 2). */
type Pair = { en: string; ar: string };

export const SAMPLE_PROJECTS: {
  id: string;
  name: Pair;
  owner: Pair;
  client: Pair;
  status: 'active' | 'onHold' | 'delivered';
  progress: number;
  priority: 'urgent' | 'high' | 'normal' | 'low';
  target: string;
}[] = [
  {
    id: 'p1',
    name: { en: 'Website Redesign', ar: 'إعادة تصميم الموقع' },
    owner: { en: 'Roger Hummer', ar: 'روجر هامر' },
    client: { en: 'Atlas Retail', ar: 'أطلس للتجزئة' },
    status: 'active',
    progress: 0.68,
    priority: 'high',
    target: '2027-01-20',
  },
  {
    id: 'p2',
    name: { en: 'Mobile App V2', ar: 'تطبيق الجوال الإصدار 2' },
    owner: { en: 'Roger Hummer', ar: 'روجر هامر' },
    client: { en: 'Internal', ar: 'داخلي' },
    status: 'active',
    progress: 0.33,
    priority: 'normal',
    target: '2027-03-30',
  },
  {
    id: 'p4',
    name: { en: 'Q1 Marketing Campaign', ar: 'حملة تسويق الربع الأول' },
    owner: { en: 'Layla Nasser', ar: 'ليلى ناصر' },
    client: { en: 'Internal', ar: 'داخلي' },
    status: 'onHold',
    progress: 0.27,
    priority: 'urgent',
    target: '2027-03-31',
  },
  {
    id: 'p5',
    name: { en: 'Brand Guidelines', ar: 'دليل الهوية' },
    owner: { en: 'Sarah Lee', ar: 'سارة لي' },
    client: { en: 'Internal', ar: 'داخلي' },
    status: 'delivered',
    progress: 1,
    priority: 'low',
    target: '2026-09-30',
  },
];

export const SAMPLE_APPROVALS: { id: string; title: Pair; requester: Pair; due: string }[] = [
  {
    id: 'a1',
    title: { en: 'Checkout page UI — rev 2', ar: 'واجهة صفحة الدفع — مراجعة 2' },
    requester: { en: 'Sarah Lee', ar: 'سارة لي' },
    due: '2026-12-11T09:30:00Z',
  },
  {
    id: 'a2',
    title: { en: 'Q1 launch announcement copy', ar: 'نص إعلان إطلاق الربع الأول' },
    requester: { en: 'Karim Adel', ar: 'كريم عادل' },
    due: '2026-12-12T09:30:00Z',
  },
  {
    id: 'a3',
    title: { en: 'Vendor contract — hosting', ar: 'عقد المورد — الاستضافة' },
    requester: { en: 'Omar Farouk', ar: 'عمر فاروق' },
    due: '2026-12-14T09:30:00Z',
  },
];

export const SAMPLE_MILESTONES: {
  id: string;
  name: Pair;
  project: Pair;
  due: string;
  atRisk?: boolean;
}[] = [
  {
    id: 'm1',
    name: { en: 'Design freeze', ar: 'تجميد التصميم' },
    project: { en: 'Website Redesign', ar: 'إعادة تصميم الموقع' },
    due: '2026-12-08',
    atRisk: true,
  },
  {
    id: 'm2',
    name: { en: 'Beta launch', ar: 'الإطلاق التجريبي' },
    project: { en: 'Mobile App V2', ar: 'تطبيق الجوال الإصدار 2' },
    due: '2026-12-18',
  },
  {
    id: 'm3',
    name: { en: 'Campaign kickoff', ar: 'انطلاق الحملة' },
    project: { en: 'Q1 Marketing Campaign', ar: 'حملة تسويق الربع الأول' },
    due: '2027-01-05',
  },
];

/** The frozen "today" used by sample data so screenshots and tests are deterministic. */
export const SAMPLE_TODAY = '2026-12-10';
export const SAMPLE_NOW = new Date('2026-12-10T09:30:00Z');
