'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Button, Card, Field, useToast } from '@plan/ui';
import { setTimesheetPeriodAction } from '../../app/(shell)/me/timesheets/actions';
import type { TimesheetPeriodKind } from '../../lib/api/timesheets';
import { Select } from '../controls';

/** Organization setting: weekly (Monday to Sunday) or calendar monthly timesheets. Administrators only. */
export function PeriodSetting({ current }: { current: TimesheetPeriodKind }) {
  const t = useTranslations('timesheets.settings');
  const router = useRouter();
  const toast = useToast();
  const [value, setValue] = useState<TimesheetPeriodKind>(current);
  const [pending, run] = useTransition();
  return (
    <Card>
      <h2 className="h3">{t('title')}</h2>
      <p className="muted">{t('help')}</p>
      <form
        className="row wrap"
        style={{ gap: 12, alignItems: 'flex-end' }}
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const res = await setTimesheetPeriodAction(value);
            if (res.ok) {
              toast(t('saved'), { tone: 'green', icon: 'check' });
              router.refresh();
            } else
              toast(res.error.code === 'TIMESHEET_PERIOD_IN_USE' ? t('inUse') : t('failed'), {
                tone: 'red',
                icon: 'alert',
              });
          });
        }}
      >
        <Field label={t('label')}>
          <Select
            value={value}
            onChange={(v) => setValue(v as TimesheetPeriodKind)}
            aria-label={t('label')}
            testId="period-kind"
            options={[
              { value: 'weekly', label: t('weekly') },
              { value: 'monthly', label: t('monthly') },
            ]}
          />
        </Field>
        <Button type="submit" disabled={pending || value === current} data-testid="period-save">
          {t('save')}
        </Button>
      </form>
    </Card>
  );
}
