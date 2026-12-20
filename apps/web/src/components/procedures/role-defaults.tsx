'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { RoleKey } from '@plan/validation';
import { Button, Card, Field, useToast } from '@plan/ui';
import { Select } from '../controls';
import { saveRoleDefaultsAction } from '../../app/(shell)/admin/procedures/actions';
import type { RoleDefault } from '../../lib/api/procedures';

export interface HolderOption {
  id: string;
  label: string;
}

const encode = (r: Pick<RoleDefault, 'membershipId' | 'teamId'>): string =>
  r.membershipId ? `m:${r.membershipId}` : r.teamId ? `t:${r.teamId}` : '';

/** The default person (or team) for each procedure role; new projects start from these. */
export function RoleDefaultsView({
  roles,
  members,
  teams,
  canManage,
}: {
  roles: RoleDefault[];
  members: HolderOption[];
  teams: HolderOption[];
  canManage: boolean;
}) {
  const t = useTranslations('procedures.roles');
  const router = useRouter();
  const toast = useToast();
  const [value, setValue] = useState<Record<string, string>>(() =>
    Object.fromEntries(roles.map((r) => [r.role, encode(r)])),
  );
  const [busy, setBusy] = useState(false);
  const options = [
    ...members.map((m) => ({ value: `m:${m.id}`, label: `${t('member')}: ${m.label}` })),
    ...teams.map((x) => ({ value: `t:${x.id}`, label: `${t('team')}: ${x.label}` })),
  ];

  const save = async () => {
    setBusy(true);
    const res = await saveRoleDefaultsAction(
      roles.map((r) => {
        const v = value[r.role] ?? '';
        return {
          role: r.role,
          membershipId: v.startsWith('m:') ? v.slice(2) : null,
          teamId: v.startsWith('t:') ? v.slice(2) : null,
        };
      }),
    );
    setBusy(false);
    if (!res.ok) {
      toast(t('saveFailed'), { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('saved'), { tone: 'green', icon: 'check' });
    router.refresh();
  };

  return (
    <section aria-label={t('title')} data-testid="procedure-roles">
      <Card>
        <div className="stack">
          {roles.map((r) => (
            <Field key={r.role} label={t(r.role as RoleKey)}>
              <Select
                value={value[r.role] ?? ''}
                disabled={!canManage}
                emptyOption={t('none')}
                onChange={(v) => setValue((x) => ({ ...x, [r.role]: v }))}
                options={options}
                testId={`role-${r.role}`}
              />
            </Field>
          ))}
        </div>
        {canManage ? (
          <Button variant="dark" disabled={busy} onClick={save} data-testid="roles-save">
            {t('save')}
          </Button>
        ) : null}
      </Card>
    </section>
  );
}
