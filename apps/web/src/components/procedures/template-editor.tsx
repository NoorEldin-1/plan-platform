'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ROLE_KEYS, validateForPublish, type RoleKey } from '@plan/validation';
import { Badge, Button, Card, Checkbox, Field, Input, useToast } from '@plan/ui';
import { Select } from '../controls';
import {
  publishProcedureAction,
  saveProcedureDraftAction,
} from '../../app/(shell)/admin/procedures/actions';
import type { ProcedureDefinition, ProcedureTemplateDetail } from '../../lib/api/procedures';

type Def = ProcedureDefinition;
type Stage = Def['stages'][number];

const slug = (s: string, taken: string[]): string => {
  const base =
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^[^a-z]+/, '')
      .slice(0, 40) || 'item';
  let k = base;
  for (let n = 2; taken.includes(k); n++) k = `${base}_${n}`;
  return k;
};

/** Why the definition cannot be published yet, or null. Mirrors the API's publish validation. */
export function publishBlocker(
  def: Def,
  t: (k: string, v?: Record<string, string | number>) => string,
): string | null {
  const total = def.stages.reduce((s, x) => s + x.weight, 0);
  if (total !== 100) return t('weightsOff', { total });
  const texts = def.stages.flatMap((s) => [
    s.name,
    s.nameAr,
    ...s.criteria.flatMap((c) => [c.text, c.textAr]),
    ...s.outputs.flatMap((o) => [o.name, o.nameAr]),
  ]);
  if (texts.some((x) => !x.trim())) return t('emptyText');
  const check = validateForPublish(def);
  return check.ok ? null : (check.errors[0] ?? null);
}

/**
 * Procedure template editor: stage weights with a live total, "done when" criteria and outputs per stage, and the
 * approver and approval mode of each gate. Publishing makes a new version; projects keep the version they started on.
 */
export function TemplateEditor({
  template,
  canManage,
}: {
  template: ProcedureTemplateDetail;
  canManage: boolean;
}) {
  const t = useTranslations('procedures.editor');
  const tr = useTranslations('procedures.roles');
  const tp = useTranslations('procedures');
  const ar = useLocale() === 'ar';
  const router = useRouter();
  const toast = useToast();
  const [def, setDef] = useState<Def>(() => structuredClone(template.draft ?? template.definition));
  const [busy, setBusy] = useState(false);
  const total = def.stages.reduce((s, x) => s + x.weight, 0);
  const blocker = useMemo(() => publishBlocker(def, t), [def, t]);

  const setStage = (i: number, patch: (s: Stage) => Stage) =>
    setDef((d) => ({ ...d, stages: d.stages.map((s, j) => (j === i ? patch(s) : s)) }));

  const save = async (): Promise<boolean> => {
    setBusy(true);
    const res = await saveProcedureDraftAction(template.id, def);
    setBusy(false);
    if (!res.ok) {
      toast(t('saveFailed'), { tone: 'red', icon: 'alert' });
      return false;
    }
    return true;
  };

  const saveDraft = async () => {
    if (await save()) {
      toast(t('saved'), { tone: 'green', icon: 'check' });
      router.refresh();
    }
  };

  const publish = async () => {
    if (blocker || !(await save())) return;
    setBusy(true);
    const res = await publishProcedureAction(template.id);
    setBusy(false);
    if (!res.ok) {
      toast(t('publishFailed'), { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('published', { version: res.data.latestVersion }), { tone: 'green', icon: 'check' });
    router.refresh();
  };

  const roleOptions = ROLE_KEYS.map((r) => ({ value: r, label: tr(r) }));
  const phaseName = (key: string) => {
    const p = def.phases.find((x) => x.key === key);
    return p ? (ar ? p.nameAr : p.name) : key;
  };

  return (
    <section aria-label={t('title')} data-testid="procedure-editor">
      <div className="page-head">
        <div>
          <Link href="/admin/procedures" className="muted">
            {t('back')}
          </Link>
          <h1 className="h1">{ar ? template.nameAr : template.name}</h1>
          <p className="muted">
            <code>{template.code}</code> · {tp('versionN', { version: template.latestVersion })}
            {template.builtIn ? ` · ${tp('builtIn')}` : ''}
          </p>
        </div>
        {canManage ? (
          <div className="row wrap">
            <span data-testid="weight-total" data-ok={total === 100} aria-live="polite">
              <Badge tone={total === 100 ? 'green' : 'red'}>{t('total', { total })}</Badge>
            </span>
            <Button variant="ghost" disabled={busy} onClick={saveDraft}>
              {t('saveDraft')}
            </Button>
            <Button
              variant="dark"
              disabled={busy || blocker !== null}
              onClick={publish}
              data-testid="procedure-publish"
            >
              {t('publish')}
            </Button>
          </div>
        ) : null}
      </div>
      {canManage && blocker ? (
        <p className="muted" role="status" data-testid="publish-blocker">
          {t('publishBlocked', { reason: blocker })}
        </p>
      ) : null}
      {!canManage ? <p className="muted">{t('readOnly')}</p> : null}
      <p className="muted">{t('totalHint')}</p>

      <h2 className="h3 mt">{t('stages')}</h2>
      <div className="stack">
        {def.stages.map((s, i) => (
          <Card key={s.code} data-testid="editor-stage" data-code={s.code}>
            <div className="row wrap between">
              <strong>
                {s.code} {ar ? s.nameAr : s.name}
              </strong>
              <span className="muted">{phaseName(s.phaseKey)}</span>
            </div>
            <div className="row wrap">
              <Field label={t('weight')}>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  inputMode="numeric"
                  value={String(s.weight)}
                  disabled={!canManage || Boolean(s.mergedInto)}
                  onChange={(e) =>
                    setStage(i, (x) => ({
                      ...x,
                      weight: Math.max(0, Math.min(100, Math.trunc(Number(e.target.value) || 0))),
                    }))
                  }
                  data-testid={`weight-${s.code}`}
                  aria-label={`${t('weight')} ${s.code}`}
                />
              </Field>
              <Field label={t('owner')}>
                <Select
                  value={s.ownerRole}
                  disabled={!canManage}
                  onChange={(v) => setStage(i, (x) => ({ ...x, ownerRole: v as RoleKey }))}
                  options={roleOptions}
                />
              </Field>
            </div>
            <h3 className="h4">{t('criteria')}</h3>
            {s.criteria.map((c, ci) => (
              <div className="row wrap" key={c.key}>
                <Field label={t('stageText')}>
                  <Input
                    dir="ltr"
                    value={c.text}
                    disabled={!canManage}
                    maxLength={500}
                    onChange={(e) =>
                      setStage(i, (x) => ({
                        ...x,
                        criteria: x.criteria.map((y, k) =>
                          k === ci ? { ...y, text: e.target.value } : y,
                        ),
                      }))
                    }
                  />
                </Field>
                <Field label={t('stageTextAr')} className={ar ? 'te-first' : undefined}>
                  <Input
                    dir="rtl"
                    value={c.textAr}
                    disabled={!canManage}
                    maxLength={500}
                    onChange={(e) =>
                      setStage(i, (x) => ({
                        ...x,
                        criteria: x.criteria.map((y, k) =>
                          k === ci ? { ...y, textAr: e.target.value } : y,
                        ),
                      }))
                    }
                  />
                </Field>
                {canManage ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setStage(i, (x) => ({
                        ...x,
                        criteria: x.criteria.filter((_, k) => k !== ci),
                      }))
                    }
                  >
                    {t('remove')}
                  </Button>
                ) : null}
              </div>
            ))}
            {canManage ? (
              <Button
                size="sm"
                variant="ghost"
                icon="plus"
                onClick={() =>
                  setStage(i, (x) => ({
                    ...x,
                    criteria: [
                      ...x.criteria,
                      {
                        key: slug(
                          `criterion ${x.criteria.length + 1}`,
                          x.criteria.map((c) => c.key),
                        ),
                        text: '',
                        textAr: '',
                      },
                    ],
                  }))
                }
              >
                {t('addCriterion')}
              </Button>
            ) : null}
            <h3 className="h4">{t('outputs')}</h3>
            {s.outputs.map((o, oi) => (
              <div className="row wrap" key={o.key}>
                <Field label={t('nameEn')}>
                  <Input
                    dir="ltr"
                    value={o.name}
                    disabled={!canManage}
                    maxLength={500}
                    onChange={(e) =>
                      setStage(i, (x) => ({
                        ...x,
                        outputs: x.outputs.map((y, k) =>
                          k === oi ? { ...y, name: e.target.value } : y,
                        ),
                      }))
                    }
                  />
                </Field>
                <Field label={t('nameAr')} className={ar ? 'te-first' : undefined}>
                  <Input
                    dir="rtl"
                    value={o.nameAr}
                    disabled={!canManage}
                    maxLength={500}
                    onChange={(e) =>
                      setStage(i, (x) => ({
                        ...x,
                        outputs: x.outputs.map((y, k) =>
                          k === oi ? { ...y, nameAr: e.target.value } : y,
                        ),
                      }))
                    }
                  />
                </Field>
                <Checkbox
                  label={t('required')}
                  checked={o.required}
                  disabled={!canManage}
                  onChange={(e) =>
                    setStage(i, (x) => ({
                      ...x,
                      outputs: x.outputs.map((y, k) =>
                        k === oi ? { ...y, required: e.target.checked } : y,
                      ),
                    }))
                  }
                />
                {canManage ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      setStage(i, (x) => ({ ...x, outputs: x.outputs.filter((_, k) => k !== oi) }))
                    }
                  >
                    {t('remove')}
                  </Button>
                ) : null}
              </div>
            ))}
            {canManage ? (
              <Button
                size="sm"
                variant="ghost"
                icon="plus"
                onClick={() =>
                  setStage(i, (x) => ({
                    ...x,
                    outputs: [
                      ...x.outputs,
                      {
                        key: slug(
                          `output ${x.outputs.length + 1}`,
                          x.outputs.map((o) => o.key),
                        ),
                        name: '',
                        nameAr: '',
                        required: true,
                      },
                    ],
                  }))
                }
              >
                {t('addOutput')}
              </Button>
            ) : null}
          </Card>
        ))}
      </div>

      <h2 className="h3 mt">{t('gates')}</h2>
      <div className="stack">
        {def.gates.map((g, gi) => (
          <Card key={g.code} data-testid="editor-gate" data-code={g.code}>
            <strong>
              {g.code} {ar ? g.nameAr : g.name}
            </strong>
            <div className="row wrap">
              <Field label={t('approver')}>
                <Select
                  value={g.approverRole}
                  disabled={!canManage}
                  onChange={(v) =>
                    setDef((d) => ({
                      ...d,
                      gates: d.gates.map((x, k) =>
                        k === gi ? { ...x, approverRole: v as RoleKey } : x,
                      ),
                    }))
                  }
                  options={roleOptions}
                />
              </Field>
              <Field label={t('mode')}>
                <Select
                  value={g.mode}
                  disabled={!canManage}
                  onChange={(v) =>
                    setDef((d) => ({
                      ...d,
                      gates: d.gates.map((x, k) =>
                        k === gi ? { ...x, mode: v === 'all' ? 'all' : 'any' } : x,
                      ),
                    }))
                  }
                  options={[
                    { value: 'any', label: t('modeAny') },
                    { value: 'all', label: t('modeAll') },
                  ]}
                />
              </Field>
            </div>
          </Card>
        ))}
      </div>

      <h2 className="h3 mt">{t('versions')}</h2>
      <ul className="muted" data-testid="procedure-versions">
        {template.versions.map((v) => (
          <li key={v.version}>{tp('versionN', { version: v.version })}</li>
        ))}
      </ul>
    </section>
  );
}
