'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Avatar, Badge, Button, Field, useConfirm, useToast } from '@plan/ui';
import {
  addProjectMemberAction,
  removeProjectMemberAction,
  updateProjectMemberAction,
} from '../../app/(shell)/projects/actions';
import type { ProjectMember, ProjectMemberRole } from '../../lib/api/projects';
import { Select } from '../controls';

/** Roles a project member can be given here; the client-guest role is managed from Client access. */
const ROLES: ProjectMemberRole[] = ['contributor', 'manager', 'reviewer', 'approver', 'viewer'];

/**
 * The people on a project, one line each. Whoever may manage the team (`project.manage_members`: the project's owner
 * and managers, organization owners) changes a role in place, removes people and adds others; everyone else reads it.
 * The owner's line is fixed: ownership moves from "Edit details". The API re-checks every rule.
 */
export function ProjectTeam({
  projectId,
  members,
  canManage,
  candidates,
}: {
  projectId: string;
  members: ProjectMember[];
  canManage: boolean;
  /** Active organization members, or null when they are not known; people already on the team are filtered out. */
  candidates: { id: string; displayName: string; email: string }[] | null;
}) {
  const t = useTranslations('projects.overview.team');
  const tr = useTranslations('projects.overview.role');
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [person, setPerson] = useState('');
  const [role, setRole] = useState<ProjectMemberRole>('contributor');
  const [busy, setBusy] = useState<string | null>(null);
  /** The role just picked, shown until the page brings the saved one. */
  const [picked, setPicked] = useState<
    Record<string, { from: ProjectMemberRole; to: ProjectMemberRole }>
  >({});
  const [pending, start] = useTransition();
  const addable = (candidates ?? []).filter((c) => !members.some((m) => m.membershipId === c.id));

  const fail = (code: string, status?: number) =>
    toast(code === 'FORBIDDEN' || status === 403 ? t('noPermission') : t('failed'), {
      tone: 'red',
      icon: 'alert',
    });

  const roleOf = (m: ProjectMember) => {
    const p = picked[m.membershipId];
    return p && p.from === m.role ? p.to : m.role;
  };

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

  async function changeRole(m: ProjectMember, to: ProjectMemberRole) {
    if (to === roleOf(m)) return;
    const before = picked;
    setPicked({ ...before, [m.membershipId]: { from: m.role, to } });
    setBusy(m.membershipId);
    const res = await updateProjectMemberAction(projectId, m.membershipId, to);
    setBusy(null);
    if (!res.ok) {
      setPicked(before);
      fail(res.error.code, res.error.status);
      return;
    }
    toast(t('roleChanged', { name: m.displayName, role: tr(to) }), {
      tone: 'green',
      icon: 'check',
    });
    router.refresh();
  }

  async function remove(m: ProjectMember) {
    const ok = await confirm({
      title: t('removeTitle', { name: m.displayName }),
      text: t('removeText'),
      confirmLabel: t('remove'),
      danger: true,
    });
    if (!ok) return;
    setBusy(m.membershipId);
    const res = await removeProjectMemberAction(projectId, m.membershipId);
    setBusy(null);
    if (!res.ok) {
      fail(res.error.code, res.error.status);
      return;
    }
    toast(t('removed', { name: m.displayName }), { tone: 'green', icon: 'check' });
    router.refresh();
  }

  return (
    <>
      {members.length === 0 ? (
        <p className="muted">{t('empty')}</p>
      ) : (
        <ul className="pj-memrows" data-testid="member-list">
          {members.map((m) => (
            <li className="pj-memrow" key={m.membershipId} data-testid={`member-${m.membershipId}`}>
              <Avatar name={m.displayName} size="sm" decorative />
              <span className="pj-memname">
                <b>{m.displayName}</b>
                <span className="muted">{m.email}</span>
              </span>
              {!canManage || m.isOwner ? (
                <Badge>{tr(m.isOwner ? 'owner' : m.role)}</Badge>
              ) : (
                <span className="pj-memedit">
                  {m.role === 'client_guest' ? (
                    <Badge>{tr(m.role)}</Badge>
                  ) : (
                    <Select
                      className="pj-memrole"
                      value={roleOf(m)}
                      disabled={busy !== null}
                      aria-label={t('roleOf', { name: m.displayName })}
                      testId={`member-role-${m.membershipId}`}
                      onChange={(v) => void changeRole(m, v as ProjectMemberRole)}
                      options={ROLES.map((r) => ({ value: r, label: tr(r) }))}
                    />
                  )}
                  <Button
                    iconOnly
                    variant="ghost"
                    icon="trash"
                    disabled={busy !== null}
                    aria-label={t('removeOf', { name: m.displayName })}
                    data-testid={`remove-member-${m.membershipId}`}
                    onClick={() => void remove(m)}
                  />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && candidates ? (
        <div className="stack pj-memadd" data-testid="project-team-manager">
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
          <p className="muted pj-sub">{t('assignHint')}</p>
        </div>
      ) : null}
    </>
  );
}
