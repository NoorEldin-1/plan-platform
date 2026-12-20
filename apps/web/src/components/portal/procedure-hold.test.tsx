// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@plan/ui';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import type { ClientAccessOverview, PortalProject } from '../../lib/api/portal';
import { ClientAccessView } from './client-access-view';
import { PortalProjectView } from './portal-project-view';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../../app/(shell)/projects/[id]/client-access/actions', () => ({}));
vi.mock('../../app/(portal)/portal/actions', () => ({ downloadAction: vi.fn() }));

const wrap = (ui: ReactNode, locale: 'en' | 'ar') =>
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar}>
      <ToastProvider>{ui}</ToastProvider>
    </NextIntlClientProvider>,
  );

const overview = (hold: ClientAccessOverview['procedureHold']): ClientAccessOverview => ({
  grants: [],
  eligibleClients: [],
  milestones: [],
  deliverables: [],
  comments: [],
  procedureHold: hold,
});
const hold = {
  requires: { code: 'S8', name: 'Quality check', nameAr: 'فحص الجودة' },
  current: { code: 'S7', name: 'Build', nameAr: 'البناء' },
};
const project = (workHidden: boolean): PortalProject =>
  ({
    project: {
      id: 'p1',
      title: 'HRSD Portal',
      titleAr: null,
      status: 'active',
      startDate: '2026-12-01',
      targetDate: '2027-03-01',
    },
    milestones: [],
    deliverables: [],
    comments: [],
    workHidden,
  }) as PortalProject;

describe('procedure hold on client sharing', () => {
  it('tells the team in Arabic which stage unlocks client sharing and where the project is', () => {
    wrap(<ClientAccessView projectId="p1" overview={overview(hold)} />, 'ar');
    const note = screen.getByTestId('procedure-hold');
    expect(note).toHaveTextContent('S8 فحص الجودة');
    expect(note).toHaveTextContent('المرحلة الحالية: S7 البناء');
  });

  it('says it in English too, and nothing when no hold applies', () => {
    const { unmount } = wrap(<ClientAccessView projectId="p1" overview={overview(hold)} />, 'en');
    expect(screen.getByTestId('procedure-hold')).toHaveTextContent(
      'Deliverables unlock for clients once S8 Quality check is done',
    );
    unmount();
    wrap(<ClientAccessView projectId="p1" overview={overview(null)} />, 'en');
    expect(screen.queryByTestId('procedure-hold')).toBeNull();
  });

  it('gives the client a plain reason in the portal', () => {
    const { unmount } = wrap(<PortalProjectView data={project(true)} />, 'ar');
    expect(screen.getByText('سيظهر العمل هنا بعد اجتياز فحص الجودة.')).toBeInTheDocument();
    unmount();
    wrap(<PortalProjectView data={project(false)} />, 'ar');
    expect(screen.queryByText('سيظهر العمل هنا بعد اجتياز فحص الجودة.')).toBeNull();
  });
});
