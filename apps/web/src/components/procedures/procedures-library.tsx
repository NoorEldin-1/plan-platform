'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Card, useToast } from '@plan/ui';
import { copyProcedureAction } from '../../app/(shell)/admin/procedures/actions';
import type { ProcedureTemplateSummary } from '../../lib/api/procedures';

/** The organization's procedure templates: built-ins first, then custom copies. */
export function ProceduresLibrary({
  templates,
  canManage,
}: {
  templates: ProcedureTemplateSummary[];
  canManage: boolean;
}) {
  const t = useTranslations('procedures');
  const ar = useLocale() === 'ar';
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  const copy = async (id: string) => {
    setBusy(id);
    const res = await copyProcedureAction(id);
    setBusy(null);
    if (!res.ok) {
      toast(t('copyFailed'), { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('copied'), { tone: 'green', icon: 'check' });
    router.push(`/admin/procedures/${res.data.id}`);
  };

  return (
    <section aria-label={t('title')} data-testid="procedures-library">
      <div className="row wrap between mb">
        <p className="muted">{t('explain')}</p>
        <Link className="btn btn-ghost" href="/admin/procedures/roles">
          {t('roleDefaultsLink')}
        </Link>
      </div>
      <Card>
        <div className="table-wrap">
          <table className="table" data-testid="procedure-table">
            <caption className="sr-only">{t('title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('col.name')}</th>
                <th scope="col">{t('col.code')}</th>
                <th scope="col">{t('col.version')}</th>
                <th scope="col">{t('col.kind')}</th>
                <th scope="col">
                  <span className="sr-only">{t('col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {templates.map((tpl) => (
                <tr key={tpl.id} data-testid="procedure-row" data-code={tpl.code}>
                  <th scope="row">
                    <Link href={`/admin/procedures/${tpl.id}`}>{ar ? tpl.nameAr : tpl.name}</Link>
                    <div className="muted">{(ar && tpl.descriptionAr) || tpl.description}</div>
                  </th>
                  <td>
                    <code>{tpl.code}</code>
                  </td>
                  <td data-testid="procedure-version">
                    {t('versionN', { version: tpl.latestVersion })}
                    {tpl.hasDraft ? (
                      <>
                        {' '}
                        <Badge tone="amber">{t('draft')}</Badge>
                      </>
                    ) : null}
                  </td>
                  <td>
                    <Badge tone={tpl.builtIn ? 'gray' : 'blue'}>
                      {tpl.builtIn ? t('builtIn') : t('custom')}
                    </Badge>
                  </td>
                  <td>
                    <div className="row">
                      <Link className="btn btn-ghost btn-sm" href={`/admin/procedures/${tpl.id}`}>
                        {canManage ? t('edit') : t('open')}
                      </Link>
                      {canManage ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy !== null}
                          onClick={() => copy(tpl.id)}
                          data-testid="procedure-copy"
                        >
                          {t('copy')}
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </section>
  );
}
