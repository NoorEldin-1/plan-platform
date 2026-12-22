export interface StatusLineStage {
  code: string;
  name: string;
  nameAr: string;
}

export interface StatusLineInput {
  project: string;
  progress: number;
  current: (StatusLineStage & { track?: string | null }) | null;
  next: (StatusLineStage & { due?: string | null }) | null;
  expectedClose?: string | null;
  blockers: string[];
}

const T = {
  en: {
    head: (p: string, x: number) => `${p} is ${x}% complete.`,
    current: 'Current stage:',
    next: 'Next:',
    by: 'by',
    close: 'Expected close:',
    blockers: 'Blockers:',
    none: 'none',
    notSet: 'not set',
    sep: ', ',
  },
  ar: {
    head: (p: string, x: number) => `مشروع ${p} مكتمل بنسبة ${x}%.`,
    current: 'المرحلة الحالية:',
    next: 'التالي:',
    by: 'بحلول',
    close: 'الإغلاق المتوقع:',
    blockers: 'العوائق:',
    none: 'لا يوجد',
    notSet: 'غير محدد',
    sep: '، ',
  },
} as const;

/** The standard status line (PDF p.11), built from data in English or Arabic. */
export function buildStatusLine(locale: 'en' | 'ar', s: StatusLineInput): string {
  const t = T[locale];
  const name = (st: StatusLineStage) => `${st.code} ${locale === 'ar' ? st.nameAr : st.name}`;
  const track = (tr: string) => (locale === 'ar' ? `مسار ${tr}` : `${tr} track`);
  const current = s.current
    ? `${name(s.current)}${s.current.track ? `${t.sep}${track(s.current.track)}` : ''}`
    : t.none;
  const next = s.next ? `${name(s.next)}${s.next.due ? ` ${t.by} ${s.next.due}` : ''}` : t.none;
  const blockers = s.blockers.length ? s.blockers.join(t.sep) : t.none;
  return [
    t.head(s.project, s.progress),
    `${t.current} ${current}.`,
    `${t.next} ${next}.`,
    `${t.close} ${s.expectedClose || t.notSet}.`,
    `${t.blockers} ${blockers}.`,
  ].join(' ');
}
