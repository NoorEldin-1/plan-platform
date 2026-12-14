'use client';

import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState, Menu, useConfirm, useToast } from '@plan/ui';
import { deleteTaskTemplateAction } from '../../app/(shell)/projects/[id]/template-actions';
import { useFormat } from '../../lib/use-format';
import type { TaskTemplate } from '../../lib/api/task-templates';
import { TemplateModal, type TemplateMember } from './template-modal';
import './templates.css';

/**
 * Task templates of a project (project settings): each is a task blueprint, optionally repeating. Anyone who may
 * create tasks can add one; changing or deleting someone else's needs project management (the API says which).
 */
export function TaskTemplatesPanel({
  projectId,
  templates,
  members,
  canCreate,
  readOnly,
}: {
  projectId: string;
  templates: TaskTemplate[];
  members: TemplateMember[];
  canCreate: boolean;
  readOnly: boolean;
}) {
  const t = useTranslations('taskTemplates');
  const tp = useTranslations('tasks.priority');
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const f = useFormat();
  const locale = useLocale();
  const [editing, setEditing] = useState<TaskTemplate | 'new' | null>(null);

  const editable = canCreate && !readOnly;

  async function remove(tpl: TaskTemplate) {
    const ok = await confirm({
      title: t('deleteTitle', { name: tpl.name }),
      text: t('deleteText'),
      confirmLabel: t('delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await deleteTaskTemplateAction(tpl.id, tpl.version);
    if (res.ok) {
      toast(t('deleted'), { icon: 'check' });
      router.refresh();
    } else {
      toast(res.error.code === 'STALE_VERSION' ? t('form.stale') : t('form.failed'), {
        tone: 'red',
      });
    }
  }

  function repeatSummary(tpl: TaskTemplate): string | null {
    const rec = tpl.recurrence;
    if (!rec) return null;
    const { rule } = rec;
    const every = rule.interval ?? 1;
    const days =
      rule.frequency === 'weekly'
        ? (rule.weekdays ?? [])
            .map((d) =>
              new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(
                new Date(Date.UTC(2023, 0, 1 + d)),
              ),
            )
            .join(', ')
        : '';
    return t(`summary.${rule.frequency}`, {
      every,
      days,
      day: rule.monthDay ?? 0,
      time: rule.time,
      zone: rec.timeZone,
    });
  }

  return (
    <Card
      title={t('title')}
      sub={t('sub')}
      actions={
        editable ? (
          <Button
            size="sm"
            icon="plus"
            data-testid="new-template"
            onClick={() => setEditing('new')}
          >
            {t('new')}
          </Button>
        ) : undefined
      }
      data-testid="task-templates"
    >
      {templates.length === 0 ? (
        <EmptyState icon="copy" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <ul className="tpl-list">
          {templates.map((tpl) => {
            const summary = repeatSummary(tpl);
            const next = tpl.recurrence?.enabled ? tpl.recurrence.nextOccurrenceAt : null;
            return (
              <li key={tpl.id} className="tpl-row" data-testid={`template-${tpl.id}`}>
                <div className="tpl-main">
                  <b>{tpl.name}</b>
                  <div className="muted tpl-sub">
                    {tpl.blueprint.title} · {tp(tpl.blueprint.priority)}
                  </div>
                  {summary ? (
                    <div className="tpl-sub">
                      <Badge tone={tpl.recurrence?.enabled ? 'blue' : 'gray'}>
                        {tpl.recurrence?.enabled ? t('repeating') : t('paused')}
                      </Badge>{' '}
                      <span>{summary}</span>
                      {next ? (
                        <span className="muted">
                          {' · '}
                          {t('next', {
                            date: f.date(next, {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                              timeZone: tpl.recurrence?.timeZone ?? 'UTC',
                            }),
                          })}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {editable && tpl.canEdit ? (
                  <Menu
                    label={t('actionsFor', { name: tpl.name })}
                    trigger={
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="more"
                        aria-label={t('actionsFor', { name: tpl.name })}
                      />
                    }
                    items={[
                      {
                        id: 'edit',
                        label: t('edit'),
                        icon: 'edit',
                        onSelect: () => setEditing(tpl),
                      },
                      {
                        id: 'delete',
                        label: t('delete'),
                        icon: 'trash',
                        danger: true,
                        onSelect: () => void remove(tpl),
                      },
                    ]}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {editing ? (
        <TemplateModal
          projectId={projectId}
          template={editing === 'new' ? undefined : editing}
          members={members}
          onClose={() => setEditing(null)}
          onSaved={() => router.refresh()}
        />
      ) : null}
    </Card>
  );
}
