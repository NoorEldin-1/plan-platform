'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Button, Field, useToast } from '@plan/ui';
import {
  addProjectMemberAction,
  removeProjectMemberAction,
} from '../../app/(shell)/projects/actions';
import type { ProjectMember, ProjectMemberRole } from '../../lib/api/projects';
import { Select } from '../controls';

/** Roles a project member can be given here; the client-guest role is managed from Client access. */
const ROLES: ProjectMemberRole[] = ['contributor', 'manager', 'reviewer', 'approver', 'viewer'];

/**
 * Adds organization members to an existing project and removes them again (`project.manage_members`).
 * Only people on the team can be assigned the project's tasks. The API re-checks every rule.
 */
export function ProjectTeamManager({
  projectId,
  members,
  candidates,
}: {
  projectId: string;
  members: ProjectMember[];
  /** Active organization members; people already on the team are filtered out here. */
  candidates: { id: string; displayName: string; email: string }[];
}) {
  const t = useTranslations('projects.overview.team');
  const tr = useTranslations('projects.overview.role');
  const router = useRouter();
  const toast = useToast();
  const [person, setPerson] = useState('');
  const [role, setRole] = useState<ProjectMemberRole>('contributor');
  const [pending, start] = useTransition();
  const addable = candidates.filter((c) => !members.some((m) => m.membershipId === c.id));

  const fail = (code: string, status?: number) =>
    toast(code === 'FORBIDDEN' || status === 403 ? t('noPermission') : t('failed'), {
      tone: 'red',
      icon: 'alert',
    });

  function add() {
    if (!person) return;
    start(async () => {
      const res = await addProjectMemberAction(projectId, { membershipId: person, role });
      if (!res.ok) {
        fail(res.error.code, res.error.status);
        return;
      }
      toast(t('added', { name: res.data.displayName }), { tone: 'green', icon: 'check' });
      setPerson('');
      router.refresh();
    });
  }

  function remove(m: ProjectMember) {
    start(async () => {
      const res = await removeProjectMemberAction(projectId, m.membershipId);
      if (!res.ok) {
        fail(res.error.code, res.error.status);
        return;
      }
      toast(t('removed', { name: m.displayName }), { tone: 'green', icon: 'check' });
      router.refresh();
    });
  }

  return (
    <div className="stack" style={{ marginTop: 12, gap: 10 }} data-testid="project-team-manager">
      {members
        .filter((m) => !m.isOwner)
        .map((m) => (
          <div className="row" key={m.membershipId} style={{ justifyContent: 'space-between' }}>
            <span className="muted">{m.displayName}</span>
            <Button
              size="sm"
              variant="default"
              disabled={pending}
              data-testid={`remove-member-${m.membershipId}`}
              onClick={() => remove(m)}
            >
              {t('remove')}
            </Button>
          </div>
        ))}
      {addable.length === 0 ? (
        <p className="muted">{t('nobodyToAdd')}</p>
      ) : (
        <>
          <Field label={t('person')}>
            <Select
              value={person}
              onChange={setPerson}
              emptyOption={t('choosePerson')}
              testId="team-add-person"
              options={addable.map((c) => ({ value: c.id, label: c.displayName || c.email }))}
            />
          </Field>
          <Field label={t('roleLabel')}>
            <Select
              value={role}
              onChange={(v) => setRole(v as ProjectMemberRole)}
              testId="team-add-role"
              options={ROLES.map((r) => ({ value: r, label: tr(r) }))}
            />
          </Field>
          <Button
            variant="dark"
            icon="plus"
            disabled={!person || pending}
            data-testid="team-add"
            onClick={add}
          >
            {t('add')}
          </Button>
        </>
      )}
      <p className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
        {t('assignHint')}
      </p>
    </div>
  );
}
