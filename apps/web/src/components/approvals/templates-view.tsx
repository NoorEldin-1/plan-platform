'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Badge, Button, Card, EmptyState, useConfirm } from '@plan/ui';
import { archiveTemplateAction } from '../../app/(shell)/approvals/actions';
import type { ApprovalTemplate } from '../../lib/api/approvals';
import { useFormat } from '../../lib/use-format';
import { useApprovalActions } from './use-approval-actions';

export function TemplatesView({
  templates,
  canManage,
  includeArchived,
}: {
  templates: ApprovalTemplate[];
  canManage: boolean;
  includeArchived: boolean;
}) {
  const t = useTranslations('approvals');
  const f = useFormat();
  const confirm = useConfirm();
  const { exec } = useApprovalActions();

  async function archive(tpl: ApprovalTemplate) {
    const ok = await confirm({
      title: t('templates.archiveTitle', { name: tpl.name }),
      text: t('templates.archiveText'),
      confirmLabel: t('templates.archive'),
      danger: true,
    });
    if (ok) await exec(archiveTemplateAction(tpl.id), t('templates.archived'));
  }

  return (
    <>
      <div className="ap-filters">
        <Link
          className="chip"
          href={includeArchived ? '/approvals/templates' : '/approvals/templates?archived=true'}
          data-testid="toggle-archived"
        >
          {includeArchived ? t('templates.hideArchived') : t('templates.showArchived')}
        </Link>
      </div>
      {templates.length === 0 ? (
        <Card className="ap-card">
          <EmptyState
            icon="approve"
            title={t('templates.emptyTitle')}
            description={t('templates.emptyText')}
          />
        </Card>
      ) : (
        <Card className="ap-card" style={{ padding: 0, overflowX: 'auto' }}>
          <table className="table ap-table" data-testid="templates-table">
            <caption className="sr-only">{t('templates.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('templates.colName')}</th>
                <th scope="col">{t('templates.colFlow')}</th>
                <th scope="col">{t('templates.colVersion')}</th>
                <th scope="col">{t('templates.colUpdated')}</th>
                <th scope="col">
                  <span className="sr-only">{t('templates.colActions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {templates.map((tpl) => (
                <tr key={tpl.id} data-testid="template-row" data-key={tpl.key}>
                  <td>
                    <div className="ap-tname">
                      <span className="ap-tico" aria-hidden="true" />
                      <div>
                        <b>{tpl.name}</b>
                        <div className="muted">
                          {tpl.key} · {tpl.resourceType}
                          {tpl.archivedAt ? (
                            <>
                              {' '}
                              <Badge tone="gray">{t('templates.archivedBadge')}</Badge>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="ap-td-flow">
                    <ol className="ap-flow" aria-label={t('templates.flowLabel')}>
                      {tpl.latest.definition.steps.map((s, i) => (
                        <li key={s.key}>
                          <span className="ap-flow-n" aria-hidden="true">
                            {i + 1}
                          </span>
                          {s.name}
                          {s.approvers.length > 1 ? (
                            <em>
                              {s.rule.mode === 'quorum'
                                ? t('templates.ruleQuorumShort', { required: s.rule.required })
                                : t(`templates.rule.${s.rule.mode}`)}
                            </em>
                          ) : null}
                          {s.condition ? <em>{t('templates.conditional')}</em> : null}
                        </li>
                      ))}
                    </ol>
                  </td>
                  <td>v{tpl.latestVersion}</td>
                  <td>{f.date(tpl.updatedAt)}</td>
                  <td>
                    {canManage && !tpl.archivedAt ? (
                      <div className="row ap-td-act">
                        <Link
                          className="btn btn-sm"
                          href={`/approvals/templates/${tpl.id}`}
                          data-testid="edit-template"
                        >
                          {t('templates.edit')}
                        </Link>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ap-danger"
                          onClick={() => archive(tpl)}
                        >
                          {t('templates.archive')}
                        </Button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
