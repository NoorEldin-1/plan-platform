'use client';

import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  Button,
  Card,
  Field,
  Icon,
  Input,
  Switch,
  Textarea,
  useToast,
  type SelectOption,
} from '@plan/ui';
import { applyStarterPlanAction } from '../../app/(shell)/projects/[id]/procedure/actions';
import { createProjectAction } from '../../app/(shell)/projects/actions';
import type { Department, Member } from '../../lib/api/org';
import type { CreateProjectBody, ProjectTemplate } from '../../lib/api/projects';
import { useFormat } from '../../lib/use-format';
import { MEMBER_ROLES } from './labels';
import { useProjectErrorMessage } from './use-project-actions';
import { DatePicker, Select } from '../controls';
import type { ProcedureTemplateSummary, RoleDefault } from '../../lib/api/procedures';
import { uploadFile } from '../files/upload-file';
import { ProjectFilePicker } from './project-file-picker';
import { ProcedureRanking } from './procedure-ranking';
import {
  ProcedureStep,
  initialProcedureDraft,
  procedureBody,
  procedureErrors,
  type HolderOption,
  type ProcedureDraft,
} from './procedure-step';

const STEPS = ['start', 'details', 'team', 'plan', 'review'] as const;
const PROCEDURE_STEPS = ['start', 'details', 'team', 'procedure', 'review'] as const;
type Step = (typeof STEPS)[number] | 'procedure';
const CODE = /^[A-Z][A-Z0-9]{1,5}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

type Role = (typeof MEMBER_ROLES)[number];
interface Draft {
  templateKey: string;
  title: string;
  titleAr: string;
  code: string;
  ownerMembershipId: string;
  departmentId: string;
  startDate: string;
  targetDate: string;
  visibility: 'members' | 'org';
  objective: string;
  clientReference: string;
  members: { membershipId: string; role: Role }[];
  phases: string[];
  milestones: { name: string; dueDate: string }[];
  deliverables: { name: string; required: boolean }[];
}

/** Built-in templates are addressed by key, organization-defined ones (no key) by id. */
const templateKeyOf = (x: ProjectTemplate): string => x.key ?? `custom-${x.id}`;

export function ProjectWizard({
  templates,
  members,
  departments,
  currentUserId,
  canUpload = false,
  procedure,
}: {
  templates: ProjectTemplate[];
  members: Member[];
  departments: Pick<Department, 'id' | 'name'>[];
  currentUserId: string;
  /** The user may attach files (`file.upload`). */
  canUpload?: boolean;
  /** Delivery procedures available to this user (feature on, `procedure.read`); absent = the toggle is hidden. */
  procedure?: {
    templates: ProcedureTemplateSummary[];
    roleDefaults: RoleDefault[];
    teams: HolderOption[];
  };
}) {
  const t = useTranslations('projects.wizard');
  const te = useTranslations('projects.edit');
  const tr = useTranslations('projects');
  const to = useTranslations('projects.overview.role');
  const router = useRouter();
  const toast = useToast();
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const errorMessage = useProjectErrorMessage();
  const me = members.find((m) => m.userId === currentUserId) ?? members[0];
  const [step, setStep] = useState<Step>('start');
  const [reached, setReached] = useState(0);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<{ field?: string; text: string } | null>(null);
  const [addId, setAddId] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [starter, setStarter] = useState(true);
  const [progress, setProgress] = useState('');
  const [d, setD] = useState<Draft>({
    templateKey: '',
    title: '',
    titleAr: '',
    code: '',
    ownerMembershipId: me?.id ?? '',
    departmentId: '',
    startDate: '',
    targetDate: '',
    visibility: 'members',
    objective: '',
    clientReference: '',
    members: [],
    phases: [],
    milestones: [],
    deliverables: [],
  });
  const tp = useTranslations('procedures.wizard');
  const [useProc, setUseProc] = useState(false);
  const [pd, setPd] = useState<ProcedureDraft>(() =>
    initialProcedureDraft(procedure?.roleDefaults ?? [], me?.id),
  );
  const setP = (patch: Partial<ProcedureDraft>) => {
    setPd((prev) => ({ ...prev, ...patch }));
    setServerError(null);
  };
  const procErr = procedureErrors(pd);
  const procValid = !procErr.template && !procErr.reason && !procErr.merge;
  const steps: readonly Step[] = useProc ? PROCEDURE_STEPS : STEPS;
  const set = (patch: Partial<Draft>) => {
    setD((prev) => ({ ...prev, ...patch }));
    setServerError(null);
  };
  const tpl = templates.find((x) => templateKeyOf(x) === d.templateKey);
  const label = (name: string, nameAr: string | null) => (ar && nameAr ? nameAr : name);
  const memberName = (id: string) => members.find((m) => m.id === id)?.displayName ?? '';

  const errors = {
    name: d.title.trim() ? '' : t('errors.name'),
    code: CODE.test(d.code) ? '' : t('errors.code'),
    owner: d.ownerMembershipId ? '' : t('errors.owner'),
    start: DATE.test(d.startDate) ? '' : t('errors.start'),
    target:
      DATE.test(d.targetDate) && (!DATE.test(d.startDate) || d.targetDate >= d.startDate)
        ? ''
        : t('errors.target'),
    milestones:
      !tpl &&
      d.milestones.some(
        (m) => !DATE.test(m.dueDate) || m.dueDate < d.startDate || m.dueDate > d.targetDate,
      )
        ? t('errors.milestoneRange')
        : '',
  };
  const detailsValid =
    !errors.name && !errors.code && !errors.owner && !errors.start && !errors.target;
  const stepIndex = steps.indexOf(step);
  const canLeave =
    step === 'details'
      ? detailsValid
      : step === 'plan'
        ? !errors.milestones
        : step === 'procedure'
          ? procValid
          : true;
  const goto = (s: Step) => {
    setTouched(false);
    setStep(s);
    setReached((r) => Math.max(r, steps.indexOf(s)));
  };
  const next = () => {
    if (!canLeave) {
      setTouched(true);
      return;
    }
    goto(steps[stepIndex + 1]!);
  };

  async function create() {
    setBusy(true);
    setServerError(null);
    const body: CreateProjectBody = {
      title: d.title.trim(),
      code: d.code,
      ownerMembershipId: d.ownerMembershipId,
      startDate: d.startDate,
      targetDate: d.targetDate,
      visibility: d.visibility,
      ...(d.titleAr.trim() ? { titleAr: d.titleAr.trim() } : {}),
      ...(d.departmentId ? { departmentId: d.departmentId } : {}),
      ...(d.objective.trim() ? { objective: d.objective.trim() } : {}),
      ...(d.clientReference.trim() ? { clientReference: d.clientReference.trim() } : {}),
      ...(d.members.length ? { members: d.members } : {}),
      ...(useProc
        ? { procedure: procedureBody(pd) }
        : tpl
          ? tpl.key
            ? { templateKey: tpl.key }
            : { templateId: tpl.id! }
          : {
              ...(d.phases.length ? { phases: d.phases.map((name) => ({ name })) } : {}),
              ...(d.milestones.length ? { milestones: d.milestones } : {}),
              ...(d.deliverables.length ? { deliverables: d.deliverables } : {}),
            }),
    };
    const res = await createProjectAction(body);
    if (!res.ok) setBusy(false);
    if (res.ok) {
      // The project exists from here on: a file or plan that fails is reported, never blocks opening it.
      const failed: string[] = [];
      for (const [i, file] of files.entries()) {
        setProgress(t('files.uploading', { current: i + 1, total: files.length }));
        const up = await uploadFile({ resourceType: 'project', resourceId: res.data.id }, file);
        if (!up.ok) failed.push(file.name);
      }
      if (failed.length)
        toast(t('files.failed', { names: failed.join(', ') }), { tone: 'red', icon: 'alert' });
      if (useProc && starter) {
        setProgress(tp('starter.preparing'));
        const plan = await applyStarterPlanAction(res.data.id, ar ? 'ar' : 'en');
        if (!plan.ok) toast(tp('starter.failed'), { tone: 'red', icon: 'alert' });
      }
      toast(tr('wizard.review.created', { name: res.data.title }), {
        tone: 'green',
        icon: 'check',
      });
      router.push(`/projects/${res.data.id}/overview`);
      return;
    }
    const text = errorMessage(res.error);
    if (res.error.code === 'PROJECT_CODE_TAKEN') {
      setServerError({ field: 'code', text });
      goto('details');
    } else {
      setServerError({ text });
    }
  }

  const ownerOptions: SelectOption[] = members.map((m) => ({ value: m.id, label: m.displayName }));
  const addable: SelectOption[] = members
    .filter((m) => m.id !== d.ownerMembershipId && !d.members.some((x) => x.membershipId === m.id))
    .map((m) => ({ value: m.id, label: m.displayName }));
  const showErr = (msg: string) => (touched && msg ? msg : undefined);

  return (
    <div className="pj-wiz">
      <ol className="pj-steps" aria-label={t('stepsLabel')}>
        {steps.map((s, i) => (
          <li key={s} className={i < stepIndex ? 'is-done' : i === stepIndex ? 'is-cur' : ''}>
            <button
              type="button"
              disabled={i > reached || i === stepIndex}
              aria-current={i === stepIndex ? 'step' : undefined}
              onClick={() => (i < stepIndex || canLeave ? goto(s) : setTouched(true))}
            >
              <span className="pj-stepdot">
                {i < stepIndex ? <Icon name="check" size={14} /> : f.num(i + 1)}
              </span>
              <span className="pj-steplbl">
                {s === 'procedure' ? tp('stepTitle') : t(`steps.${s}`)}
              </span>
            </button>
          </li>
        ))}
      </ol>

      <Card className="pj-wizcard">
        <h2 className="h3" style={{ marginTop: 0 }} data-testid="wizard-step-title">
          {step === 'start' && t('start.title')}
          {step === 'details' && t('details.title')}
          {step === 'team' && t('team.title')}
          {step === 'plan' && t('plan.title')}
          {step === 'procedure' && tp('stepTitle')}
          {step === 'review' && t('review.title')}
        </h2>

        {step === 'start' && procedure ? (
          <div className="mb">
            <Switch
              label={tp('use')}
              checked={useProc}
              onChange={(e) => {
                setUseProc(e.target.checked);
                if (e.target.checked) set({ templateKey: '' });
                setReached(0);
              }}
              data-testid="use-procedure"
            />
            <p className="muted">{tp('useHint')}</p>
          </div>
        ) : null}

        {step === 'start' && !useProc ? (
          <div className="grid g2 pj-tpls" role="radiogroup" aria-label={t('start.templates')}>
            {[
              { key: '', name: t('start.blank'), text: t('start.blankText') },
              ...templates.map((x) => ({
                key: templateKeyOf(x),
                name: label(x.name, x.nameAr),
                text: `${t('start.phasesCount', { count: x.definition.phases.length })}, ${t('start.milestonesCount', { count: x.definition.milestones.length })}, ${t('start.deliverablesCount', { count: x.definition.deliverables.length })}`,
              })),
            ].map((o) => {
              const usable = o.key === '' || templates.some((x) => templateKeyOf(x) === o.key);
              return (
                <button
                  key={o.key || 'blank'}
                  type="button"
                  role="radio"
                  aria-checked={d.templateKey === o.key}
                  className="pj-tpl"
                  disabled={!usable}
                  data-testid="template-option"
                  onClick={() => set({ templateKey: o.key })}
                >
                  <span className="pj-tplico">
                    <Icon name={o.key === '' ? 'file' : 'layers'} size={20} />
                  </span>
                  <span>
                    <b>{o.name}</b>
                    <span className="muted">{o.text}</span>
                  </span>
                  {d.templateKey === o.key ? (
                    <Icon name="check" size={16} className="pj-tplck" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {step === 'details' ? (
          <div className="form-grid">
            <Field label={t('details.name')} required error={showErr(errors.name)}>
              <Input
                value={d.title}
                maxLength={120}
                onChange={(e) => set({ title: e.target.value })}
              />
            </Field>
            <Field label={t('details.nameAr')} hint={t('details.nameArHint')}>
              <Input
                dir="rtl"
                value={d.titleAr}
                maxLength={120}
                onChange={(e) => set({ titleAr: e.target.value })}
              />
            </Field>
            <Field
              label={t('details.code')}
              required
              hint={t('details.codeHint')}
              error={serverError?.field === 'code' ? serverError.text : showErr(errors.code)}
            >
              <Input
                value={d.code}
                maxLength={6}
                onChange={(e) => set({ code: e.target.value.toUpperCase() })}
              />
            </Field>
            <Field label={t('details.owner')} required error={showErr(errors.owner)}>
              <Select
                options={ownerOptions}
                value={d.ownerMembershipId}
                placeholder={t('details.ownerPlaceholder')}
                onChange={(v) => {
                  // The project owner role follows the owner until someone picks another person for it.
                  if (pd.roles.project_owner === `m:${d.ownerMembershipId}`)
                    setP({ roles: { ...pd.roles, project_owner: v ? `m:${v}` : '' } });
                  set({ ownerMembershipId: v });
                }}
              />
            </Field>
            <Field label={t('details.department')} hint={te('departmentHint')}>
              <Select
                options={[
                  { value: '', label: t('details.departmentNone') },
                  ...departments.map((x) => ({ value: x.id, label: x.name })),
                ]}
                value={d.departmentId}
                onChange={(v) => set({ departmentId: v })}
              />
            </Field>
            <Field label={t('details.visibility')}>
              <Select
                options={[
                  { value: 'members', label: t('details.visibilityMembers') },
                  { value: 'org', label: t('details.visibilityOrg') },
                ]}
                value={d.visibility}
                onChange={(v) => set({ visibility: v === 'org' ? 'org' : 'members' })}
              />
            </Field>
            <Field label={t('details.start')} required error={showErr(errors.start)}>
              <DatePicker
                value={d.startDate}
                onChange={(v) => set({ startDate: v })}
                clearable={false}
              />
            </Field>
            <Field label={t('details.target')} required error={showErr(errors.target)}>
              <DatePicker
                value={d.targetDate}
                min={d.startDate || undefined}
                onChange={(v) => set({ targetDate: v })}
                clearable={false}
              />
            </Field>
            <Field label={t('details.client')}>
              <Input
                value={d.clientReference}
                maxLength={120}
                onChange={(e) => set({ clientReference: e.target.value })}
              />
            </Field>
            <Field label={t('details.objective')}>
              <Textarea
                value={d.objective}
                maxLength={2000}
                onChange={(e) => set({ objective: e.target.value })}
              />
            </Field>
          </div>
        ) : null}
        {step === 'details' && canUpload ? (
          <ProjectFilePicker files={files} onChange={setFiles} />
        ) : null}

        {step === 'team' ? (
          <>
            <p className="muted">{t('team.text')}</p>
            <div className="card pj-memrows">
              <div className="pj-memrow">
                <span className="pj-memname">
                  <b>{memberName(d.ownerMembershipId)}</b>
                </span>
                <span className="badge">{t('team.owner')}</span>
              </div>
              {d.members.map((m) => (
                <div className="pj-memrow" key={m.membershipId} data-testid="team-row">
                  <span className="pj-memname">
                    <b>{memberName(m.membershipId)}</b>
                  </span>
                  <Select
                    aria-label={`${t('team.role')}: ${memberName(m.membershipId)}`}
                    options={MEMBER_ROLES.map((r) => ({ value: r, label: to(r) }))}
                    value={m.role}
                    onChange={(v) =>
                      set({
                        members: d.members.map((x) => (x === m ? { ...x, role: v as Role } : x)),
                      })
                    }
                  />
                  <Button
                    iconOnly
                    size="sm"
                    variant="ghost"
                    icon="x"
                    aria-label={t('team.remove', { name: memberName(m.membershipId) })}
                    onClick={() => set({ members: d.members.filter((x) => x !== m) })}
                  />
                </div>
              ))}
              {d.members.length === 0 ? <p className="muted">{t('team.empty')}</p> : null}
            </div>
            <div className="row pj-addmem mt">
              <Select
                aria-label={t('team.addPlaceholder')}
                options={addable}
                value={addId}
                placeholder={t('team.addPlaceholder')}
                onChange={setAddId}
              />
              <Button
                icon="plus"
                disabled={!addId}
                onClick={() => {
                  set({ members: [...d.members, { membershipId: addId, role: 'contributor' }] });
                  setAddId('');
                }}
              >
                {t('team.add')}
              </Button>
            </div>
          </>
        ) : null}

        {step === 'procedure' && procedure ? (
          <div className="mb">
            <Switch
              label={tp('starter.label')}
              checked={starter}
              onChange={(e) => setStarter(e.target.checked)}
              data-testid="starter-plan"
            />
            <p className="muted">{tp('starter.hint')}</p>
          </div>
        ) : null}
        {step === 'procedure' && procedure ? (
          <ProcedureStep
            draft={pd}
            onChange={setP}
            templates={procedure.templates}
            members={members.map((m) => ({ id: m.id, label: m.displayName }))}
            teams={procedure.teams}
            touched={touched}
            ranking={<ProcedureRanking draft={pd} set={setP} />}
          />
        ) : null}

        {step === 'plan' ? (
          tpl ? (
            <>
              <p className="muted">{t('plan.templateText')}</p>
              <PlanPreview
                phases={tpl.definition.phases.map((p) => label(p.name, p.nameAr ?? null))}
                milestones={tpl.definition.milestones.map((m) => label(m.name, m.nameAr ?? null))}
                deliverables={tpl.definition.deliverables.map((x) =>
                  label(x.name, x.nameAr ?? null),
                )}
              />
            </>
          ) : (
            <div className="col" style={{ gap: 18 }}>
              <p className="muted">{t('plan.blankText')}</p>
              <fieldset className="pj-fs">
                <legend>{t('plan.phases')}</legend>
                {d.phases.map((p, i) => (
                  <div className="pj-prow mb" key={i}>
                    <Input
                      aria-label={t('plan.phaseName')}
                      value={p}
                      maxLength={120}
                      onChange={(e) =>
                        set({ phases: d.phases.map((x, j) => (j === i ? e.target.value : x)) })
                      }
                    />
                    <Button
                      iconOnly
                      size="sm"
                      variant="ghost"
                      icon="x"
                      aria-label={t('plan.remove', { name: p || t('plan.phaseName') })}
                      onClick={() => set({ phases: d.phases.filter((_, j) => j !== i) })}
                    />
                  </div>
                ))}
                <Button size="sm" icon="plus" onClick={() => set({ phases: [...d.phases, ''] })}>
                  {t('plan.addPhase')}
                </Button>
              </fieldset>
              <fieldset className="pj-fs">
                <legend>{t('plan.milestones')}</legend>
                {d.milestones.map((m, i) => (
                  <div className="pj-prow mb" key={i}>
                    <Input
                      aria-label={t('plan.milestoneName')}
                      value={m.name}
                      maxLength={120}
                      onChange={(e) =>
                        set({
                          milestones: d.milestones.map((x, j) =>
                            j === i ? { ...x, name: e.target.value } : x,
                          ),
                        })
                      }
                    />
                    <DatePicker
                      aria-label={t('plan.milestoneDate')}
                      className="pj-xs"
                      value={m.dueDate}
                      clearable={false}
                      onChange={(v) =>
                        set({
                          milestones: d.milestones.map((x, j) =>
                            j === i ? { ...x, dueDate: v } : x,
                          ),
                        })
                      }
                    />
                    <Button
                      iconOnly
                      size="sm"
                      variant="ghost"
                      icon="x"
                      aria-label={t('plan.remove', { name: m.name || t('plan.milestoneName') })}
                      onClick={() => set({ milestones: d.milestones.filter((_, j) => j !== i) })}
                    />
                  </div>
                ))}
                {touched && errors.milestones ? (
                  <div className="error-text">{errors.milestones}</div>
                ) : null}
                <Button
                  size="sm"
                  icon="plus"
                  onClick={() =>
                    set({ milestones: [...d.milestones, { name: '', dueDate: d.startDate }] })
                  }
                >
                  {t('plan.addMilestone')}
                </Button>
              </fieldset>
              <fieldset className="pj-fs">
                <legend>{t('plan.deliverables')}</legend>
                {d.deliverables.map((x, i) => (
                  <div className="pj-prow mb" key={i}>
                    <Input
                      aria-label={t('plan.deliverableName')}
                      value={x.name}
                      maxLength={120}
                      onChange={(e) =>
                        set({
                          deliverables: d.deliverables.map((y, j) =>
                            j === i ? { ...y, name: e.target.value } : y,
                          ),
                        })
                      }
                    />
                    <label className="row gap-sm">
                      <input
                        type="checkbox"
                        checked={x.required}
                        onChange={(e) =>
                          set({
                            deliverables: d.deliverables.map((y, j) =>
                              j === i ? { ...y, required: e.target.checked } : y,
                            ),
                          })
                        }
                      />
                      {t('plan.required')}
                    </label>
                    <Button
                      iconOnly
                      size="sm"
                      variant="ghost"
                      icon="x"
                      aria-label={t('plan.remove', { name: x.name || t('plan.deliverableName') })}
                      onClick={() =>
                        set({ deliverables: d.deliverables.filter((_, j) => j !== i) })
                      }
                    />
                  </div>
                ))}
                <Button
                  size="sm"
                  icon="plus"
                  onClick={() =>
                    set({ deliverables: [...d.deliverables, { name: '', required: true }] })
                  }
                >
                  {t('plan.addDeliverable')}
                </Button>
              </fieldset>
            </div>
          )
        ) : null}

        {step === 'review' ? (
          <>
            <p className="muted">{t('review.text')}</p>
            <dl className="pj-dl" data-testid="review">
              <dt>{t('details.name')}</dt>
              <dd>{d.title}</dd>
              <dt>{t('details.code')}</dt>
              <dd>{d.code}</dd>
              <dt>{t('details.owner')}</dt>
              <dd>{memberName(d.ownerMembershipId)}</dd>
              <dt>{t('details.start')}</dt>
              <dd>
                {t('review.dates', {
                  start: f.dateLong(d.startDate),
                  end: f.dateLong(d.targetDate),
                })}
              </dd>
              <dt>{t('review.template')}</dt>
              <dd data-testid="review-template">
                {useProc
                  ? (() => {
                      const x = procedure?.templates.find((y) => y.id === pd.templateId);
                      return x ? `${tp('stepTitle')}: ${x.code} · ${ar ? x.nameAr : x.name}` : '';
                    })()
                  : tpl
                    ? label(tpl.name, tpl.nameAr)
                    : t('review.blank')}
              </dd>
              {d.clientReference.trim() ? (
                <>
                  <dt>{t('details.client')}</dt>
                  <dd>{d.clientReference.trim()}</dd>
                </>
              ) : null}
              {files.length ? (
                <>
                  <dt>{t('files.title')}</dt>
                  <dd>{t('files.count', { count: files.length })}</dd>
                </>
              ) : null}
              <dt>{t('steps.team')}</dt>
              <dd>{t('review.teamLine', { count: d.members.length + 1 })}</dd>
              <dt>{useProc ? tp('stepTitle') : t('steps.plan')}</dt>
              <dd>
                {useProc
                  ? tp('reviewLine', {
                      merges: procedureBody(pd).tailoring.length,
                      hybrid: pd.hybridCode || '—',
                    })
                  : t('review.planLine', {
                      phases: tpl ? tpl.definition.phases.length : d.phases.length,
                      milestones: tpl ? tpl.definition.milestones.length : d.milestones.length,
                      deliverables: tpl
                        ? tpl.definition.deliverables.length
                        : d.deliverables.length,
                    })}
              </dd>
            </dl>
            {serverError && !serverError.field ? (
              <div className="error-text mt" role="alert">
                {serverError.text}
              </div>
            ) : null}
          </>
        ) : null}
      </Card>

      <div className="pj-wizfoot">
        <Button disabled={stepIndex === 0 || busy} onClick={() => goto(steps[stepIndex - 1]!)}>
          {t('back')}
        </Button>
        <span className="muted">
          {t('stepOf', { current: f.num(stepIndex + 1), total: f.num(steps.length) })}
        </span>
        {step === 'review' ? (
          <Button variant="dark" loading={busy} onClick={() => void create()}>
            {busy ? progress || t('creating') : t('create')}
          </Button>
        ) : (
          <Button variant="dark" onClick={next}>
            {t('continue')}
          </Button>
        )}
      </div>
    </div>
  );
}

function PlanPreview({
  phases,
  milestones,
  deliverables,
}: {
  phases: string[];
  milestones: string[];
  deliverables: string[];
}) {
  const t = useTranslations('projects.wizard.plan');
  const block = (title: string, items: string[]) => (
    <div>
      <h3 className="h3">{title}</h3>
      {items.length ? (
        <ul>
          {items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t('none')}</p>
      )}
    </div>
  );
  return (
    <div className="grid g3" data-testid="plan-preview">
      {block(t('phases'), phases)}
      {block(t('milestones'), milestones)}
      {block(t('deliverables'), deliverables)}
    </div>
  );
}
