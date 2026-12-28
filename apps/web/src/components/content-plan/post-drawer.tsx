'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Button,
  Checkbox,
  cx,
  Drawer,
  Field,
  Icon,
  Input,
  Textarea,
  useConfirm,
  useToast,
} from '@plan/ui';
import { PLAN_CHANNELS, PLAN_TYPES, X_LIMIT, type PlanChannel } from '@plan/validation';
import {
  archivePostAction,
  createPostAction,
  restorePostAction,
  updatePostAction,
} from '../../app/(shell)/studio/plan/actions';
import type { PlanPost } from '../../lib/api/content-plan';
import { useFormat } from '../../lib/use-format';
import { DatePicker, Select, TimeField } from '../controls';
import { Stars, StatusPill } from './bits';
import { OneOsNote } from './one-os-note';
import {
  CHANNEL_INFO,
  draftInput,
  draftPatch,
  draftProblems,
  hasResults,
  togglePlatform,
  withChannels,
  withStatus,
  type DraftChannel,
  type PostDraft,
} from './plan-logic';
import { attempt, useLeaveGuard, usePlanErrors, useProjectName } from './use-plan';

export interface PlanPeople {
  id: string;
  name: string;
}

/**
 * One post: everything the table shows and, per platform, its own text, link and numbers. Nothing is stored before
 * Save; closing with changes asks first. Without `post` it writes a new one from `initial`.
 */
export function PostDrawer({
  post,
  initial,
  projects,
  people,
  timeZone,
  canWrite,
  oneOs,
  onOneOs,
  onClose,
  onSaved,
  onReload,
  onGone,
}: {
  post: PlanPost | null;
  initial: PostDraft;
  projects: PlanPeople[];
  people: PlanPeople[];
  /** People of one organization sit in many countries: the time says whose clock it is on. */
  timeZone?: string;
  canWrite: boolean;
  oneOs: { canSend: boolean } | null;
  /** The post was sent to One OS or taken back: opens it as it is now. */
  onOneOs: (post: PlanPost) => void;
  onClose: () => void;
  onSaved: (post: PlanPost) => void;
  /** Someone else changed the post: reads it again and opens the newest version. */
  onReload: () => void;
  onGone: (id: string) => void;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const confirm = useConfirm();
  const toast = useToast();
  const errors = usePlanErrors();
  const projectName = useProjectName();
  const [draft, setDraft] = useState(initial);
  const [tab, setTab] = useState<PlanChannel | ''>('');
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<{ text: string; stale: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const banner = useRef<HTMLDivElement>(null);
  // Saving is possible from anywhere in the form, the reason of a refusal stands at its top.
  useEffect(() => {
    if (error) banner.current?.scrollIntoView?.({ block: 'center' });
  }, [error]);
  const dirty = canWrite && JSON.stringify(draft) !== JSON.stringify(initial);
  const askLeave = useLeaveGuard(dirty);
  const problems = shown ? draftProblems(draft) : [];
  const ro = !canWrite;

  const set = (patch: Partial<PostDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setChannel = (channel: PlanChannel, patch: Partial<DraftChannel>) =>
    setDraft((d) =>
      withChannels(
        d,
        d.channels.map((c) => (c.channel === channel ? { ...c, ...patch } : c)),
      ),
    );
  const close = async () => {
    if (sending.current) return;
    if (dirty && !(await askLeave())) return;
    onClose();
  };
  const toggle = async (channel: PlanChannel) => {
    const had = draft.channels.find((c) => c.channel === channel);
    if (had && hasResults(had)) {
      const ok = await confirm({
        title: t('panel.dropTitle', { platform: CHANNEL_INFO[channel].name }),
        text: t('panel.dropText'),
        confirmLabel: t('panel.drop'),
        cancelLabel: t('cancel'),
        danger: true,
      });
      if (!ok) return;
    }
    setDraft((d) => togglePlatform(d, channel));
  };

  const save = async () => {
    // A ref, not the state: a double click arrives before the button is drawn disabled.
    if (sending.current) return;
    setShown(true);
    setError(null);
    if (draftProblems(draft).length > 0) {
      setError({ text: t('panel.fix'), stale: false });
      return;
    }
    if (post && !dirty) return onClose();
    sending.current = true;
    setBusy(true);
    const res = await attempt(() =>
      post
        ? updatePostAction(post.id, post.version, draftPatch(draft, initial))
        : createPostAction(draftInput(draft)),
    );
    sending.current = false;
    setBusy(false);
    if (!res.ok) {
      setError({ text: errors.text(res.error), stale: res.error.code === 'STALE_VERSION' });
      return;
    }
    toast(t(post ? 'saved' : 'created'), { tone: 'green', icon: 'check' });
    onSaved(res.data);
  };

  const remove = async () => {
    if (!post || sending.current) return;
    const ok = await confirm({
      title: t('panel.deleteTitle'),
      text: t(oneOs && post.externalRef ? 'oneOs.deleteText' : 'panel.deleteText'),
      confirmLabel: t('panel.delete'),
      cancelLabel: t('cancel'),
      danger: true,
    });
    if (!ok || sending.current) return;
    sending.current = true;
    setBusy(true);
    const res = await attempt(() => archivePostAction(post.id, post.version));
    sending.current = false;
    setBusy(false);
    if (!res.ok) {
      setError({ text: errors.text(res.error), stale: res.error.code === 'STALE_VERSION' });
      return;
    }
    let used = false;
    toast(t('deleted'), {
      icon: 'trash',
      duration: 10_000,
      action: (
        <Button
          size="sm"
          onClick={async () => {
            if (used) return;
            used = true;
            const back = await attempt(() => restorePostAction(post.id, res.data.version));
            if (!back.ok) {
              used = false;
              errors.fail(back.error);
              return;
            }
            toast(t('restored'), { tone: 'green', icon: 'check' });
            onSaved(back.data);
          }}
        >
          {t('undo')}
        </Button>
      ),
    });
    onGone(post.id);
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('copied'), { tone: 'green', icon: 'check' });
    } catch {
      toast(t('copyFailed'), { tone: 'amber', icon: 'alert' });
    }
  };
  const labelled = (label: string, text: string, what: string): ReactNode => (
    <span className="cp-lab">
      {label}
      <Button
        size="sm"
        variant="ghost"
        icon="copy"
        disabled={!text.trim()}
        aria-label={t('panel.copyWhat', { what })}
        onClick={(e) => {
          e.preventDefault();
          void copy(text);
        }}
      >
        {t('panel.copy')}
      </Button>
    </span>
  );

  const active = draft.channels.find((c) => c.channel === tab) ?? null;
  const own = active !== null && active.caption !== null;
  const caption = own ? active.caption! : draft.caption;
  const forX = draft.channels.find((c) => c.channel === 'x');
  const xLength = forX ? (forX.caption ?? draft.caption).length : 0;
  const projectOptions = projects.map((p) => ({ value: p.id, label: p.name }));
  if (post?.projectId && !projects.some((p) => p.id === post.projectId))
    projectOptions.push({ value: post.projectId, label: projectName(post) ?? t('hiddenProject') });
  const ownerOptions = people.map((p) => ({ value: p.id, label: p.name }));
  if (post?.owner && !people.some((p) => p.id === post.owner!.membershipId))
    ownerOptions.push({ value: post.owner.membershipId, label: post.owner.displayName });

  return (
    <Drawer
      open
      onClose={() => void close()}
      title={post ? draft.heading.trim() || t('noHeading') : t('newPost')}
      closeLabel={t('close')}
      className="cp-drawer"
      subtitle={
        <StatusPill
          status={draft.status}
          label={t('columns.status')}
          onChange={ro ? undefined : (status) => setDraft((d) => withStatus(d, status))}
        />
      }
      footer={
        ro ? (
          <Button onClick={onClose}>{t('close')}</Button>
        ) : (
          <>
            {post ? (
              <Button
                variant="ghost"
                icon="trash"
                className="cp-del"
                disabled={busy}
                onClick={() => void remove()}
              >
                {t('panel.deletePost')}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => void close()}>
              {t('close')}
            </Button>
            <Button
              variant="dark"
              loading={busy}
              onClick={() => void save()}
              data-testid="plan-save"
            >
              {t(post ? 'save' : 'panel.create')}
            </Button>
          </>
        )
      }
    >
      <form
        className="cp-form"
        data-testid="plan-panel"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ro) void save();
        }}
      >
        {error ? (
          <div className="banner danger" role="alert" ref={banner}>
            <Icon name="alert" size={18} />
            <span className="cp-grow">{error.text}</span>
            {error.stale ? (
              <Button size="sm" onClick={onReload}>
                {t('panel.reload')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {post && oneOs ? (
          <OneOsNote post={post} dirty={dirty} canSend={oneOs.canSend} onChanged={onOneOs} />
        ) : null}
        <Field
          label={t('columns.heading')}
          required={draft.status !== 'idea'}
          error={problems.includes('heading') ? t('problem.heading') : undefined}
        >
          <Input
            dir="auto"
            data-autofocus
            maxLength={300}
            readOnly={ro}
            value={draft.heading}
            onChange={(e) => set({ heading: e.target.value })}
          />
        </Field>
        <div className="cp-two">
          <Field
            label={t('columns.date')}
            required
            error={problems.includes('date') ? t('problem.date') : undefined}
          >
            <DatePicker
              value={draft.plannedDate}
              onChange={(plannedDate) => set({ plannedDate })}
              clearable={false}
              disabled={ro}
              min="2000-01-01"
              max="2100-12-31"
            />
          </Field>
          <Field
            label={t('columns.time')}
            hint={timeZone ? t('panel.timeZone', { zone: timeZone }) : undefined}
          >
            <TimeField
              value={draft.plannedTime}
              onChange={(plannedTime) => set({ plannedTime })}
              disabled={ro}
            />
          </Field>
          <Field label={t('columns.type')}>
            <Select
              value={draft.type}
              options={PLAN_TYPES.map((v) => ({ value: v, label: t(`type.${v}`) }))}
              onChange={(v) => set({ type: v as PostDraft['type'] })}
              disabled={ro}
            />
          </Field>
          <Field label={t('columns.owner')}>
            <Select
              value={draft.owner}
              emptyOption={t('noOwner')}
              options={ownerOptions}
              onChange={(owner) => set({ owner })}
              disabled={ro}
            />
          </Field>
          <Field label={t('panel.plan')}>
            <Select
              value={draft.projectId}
              emptyOption={t('companyPlan')}
              options={projectOptions}
              onChange={(projectId) => set({ projectId })}
              disabled={ro}
              testId="plan-project"
            />
          </Field>
          <Field label={t('panel.product')}>
            <Input
              dir="auto"
              maxLength={120}
              readOnly={ro}
              value={draft.product}
              onChange={(e) => set({ product: e.target.value })}
            />
          </Field>
        </div>

        <div className="field" role="group" aria-label={t('columns.channels')}>
          <span className="label">{t('columns.channels')}</span>
          <div className="cp-pick">
            {PLAN_CHANNELS.map((c) => (
              <button
                key={c}
                type="button"
                className="chip"
                style={{ '--c': CHANNEL_INFO[c].color } as CSSProperties}
                aria-pressed={draft.channels.some((x) => x.channel === c)}
                disabled={ro}
                onClick={() => void toggle(c)}
              >
                <i aria-hidden="true" />
                <bdi>{CHANNEL_INFO[c].name}</bdi>
              </button>
            ))}
          </div>
          {problems.includes('platform') ? (
            <p className="error-text" role="alert">
              {t('problem.platform')}
            </p>
          ) : null}
        </div>

        <Field
          label={labelled(t('columns.caption'), caption, t('columns.caption'))}
          hint={
            active && !own
              ? t('panel.usesShared')
              : own
                ? t('panel.ownFor', { platform: CHANNEL_INFO[active.channel].name })
                : undefined
          }
        >
          {draft.channels.length > 0 ? (
            <div className="cp-pick" role="group" aria-label={t('panel.captionFor')}>
              <button
                type="button"
                className="chip"
                aria-pressed={active === null}
                onClick={() => setTab('')}
              >
                {t('allPlatforms')}
              </button>
              {draft.channels.map((c) => (
                <button
                  key={c.channel}
                  type="button"
                  className="chip"
                  aria-pressed={active?.channel === c.channel}
                  onClick={() => setTab(c.channel)}
                >
                  <bdi>{CHANNEL_INFO[c.channel].name}</bdi>
                  {c.caption !== null ? (
                    <>
                      <Icon name="edit" size={13} />
                      <span className="sr-only">{t('panel.hasOwn')}</span>
                    </>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}
          <Textarea
            dir="auto"
            rows={6}
            maxLength={10_000}
            readOnly={ro || (active !== null && !own)}
            value={caption}
            onChange={(e) =>
              own
                ? setChannel(active.channel, { caption: e.target.value })
                : set({ caption: e.target.value })
            }
          />
        </Field>
        <div className="cp-under">
          {xLength > 0 ? (
            <span className={cx('cp-sub', xLength > X_LIMIT && 'is-late')} data-testid="x-count">
              {xLength > X_LIMIT
                ? t('panel.xTooLong', { count: f.num(xLength), limit: f.num(X_LIMIT) })
                : t('panel.xCount', { count: f.num(xLength), limit: f.num(X_LIMIT) })}
            </span>
          ) : (
            <span />
          )}
          {active && !ro ? (
            <Button
              size="sm"
              onClick={async () => {
                if (!own) return setChannel(active.channel, { caption: draft.caption });
                if (active.caption !== draft.caption && active.caption!.trim()) {
                  const ok = await confirm({
                    title: t('panel.sharedTitle'),
                    text: t('panel.sharedText', { platform: CHANNEL_INFO[active.channel].name }),
                    confirmLabel: t('panel.useShared'),
                    cancelLabel: t('cancel'),
                  });
                  if (!ok) return;
                }
                setChannel(active.channel, { caption: null });
              }}
            >
              {own
                ? t('panel.useShared')
                : t('panel.writeOwn', { platform: CHANNEL_INFO[active.channel].name })}
            </Button>
          ) : null}
        </div>

        <Field label={labelled(t('columns.hashtags'), draft.hashtags, t('columns.hashtags'))}>
          <Input
            dir="auto"
            maxLength={2000}
            readOnly={ro}
            value={draft.hashtags}
            onChange={(e) => set({ hashtags: e.target.value })}
          />
        </Field>
        <Field label={labelled(t('columns.imageBrief'), draft.imageBrief, t('columns.imageBrief'))}>
          <Textarea
            dir="auto"
            rows={3}
            maxLength={4000}
            readOnly={ro}
            placeholder={ro ? undefined : t('panel.imageHint')}
            value={draft.imageBrief}
            onChange={(e) => set({ imageBrief: e.target.value })}
          />
        </Field>
        <Field
          label={t('columns.designUrl')}
          error={problems.includes('designUrl') ? t('problem.link') : undefined}
        >
          <Input
            dir="ltr"
            inputMode="url"
            maxLength={2000}
            readOnly={ro}
            placeholder={ro ? undefined : 'https://'}
            value={draft.designUrl}
            onChange={(e) => set({ designUrl: e.target.value })}
          />
        </Field>
        <Field label={t('columns.notes')}>
          <Textarea
            dir="auto"
            rows={2}
            maxLength={4000}
            readOnly={ro}
            value={draft.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </Field>

        <section className="cp-sec" aria-label={t('panel.results')}>
          <h3 className="h3">{t('panel.results')}</h3>
          {draft.channels.length === 0 ? (
            <p className="muted">{t('panel.pickFirst')}</p>
          ) : (
            <>
              <div className="cp-res is-head" aria-hidden="true">
                <span>{t('panel.isOut')}</span>
                <span>{t('panel.postLink')}</span>
                <span>{t('columns.views')}</span>
                <span>{t('columns.engagement')}</span>
              </div>
              {draft.channels.map((c) => {
                const name = CHANNEL_INFO[c.channel].name;
                const badCount = problems.includes(`count:${c.channel}`);
                return (
                  <div key={c.channel} className="cp-res" data-testid={`result-${c.channel}`}>
                    <Checkbox
                      label={<bdi>{name}</bdi>}
                      aria-label={t('panel.isOutOn', { platform: name })}
                      checked={c.state === 'published'}
                      disabled={ro}
                      onChange={(e) =>
                        setChannel(c.channel, { state: e.target.checked ? 'published' : 'pending' })
                      }
                    />
                    <Input
                      dir="ltr"
                      inputMode="url"
                      placeholder="https://"
                      maxLength={2000}
                      readOnly={ro}
                      invalid={problems.includes(`url:${c.channel}`)}
                      aria-label={t('panel.linkOf', { platform: name })}
                      value={c.url}
                      onChange={(e) => setChannel(c.channel, { url: e.target.value })}
                    />
                    <Input
                      inputMode="numeric"
                      maxLength={16}
                      readOnly={ro}
                      invalid={badCount}
                      aria-label={t('panel.viewsOf', { platform: name })}
                      placeholder={t('columns.views')}
                      value={c.views}
                      onChange={(e) => setChannel(c.channel, { views: e.target.value })}
                    />
                    <Input
                      inputMode="numeric"
                      maxLength={16}
                      readOnly={ro}
                      invalid={badCount}
                      aria-label={t('panel.engagementOf', { platform: name })}
                      placeholder={t('columns.engagement')}
                      value={c.engagement}
                      onChange={(e) => setChannel(c.channel, { engagement: e.target.value })}
                    />
                    {c.state === 'failed' ? (
                      <label className="cp-why">
                        <span>{t('panel.failed')}</span>
                        <Input
                          dir="auto"
                          maxLength={500}
                          readOnly={ro}
                          placeholder={ro ? undefined : t('panel.failedWhy')}
                          value={c.error}
                          onChange={(e) => setChannel(c.channel, { error: e.target.value })}
                        />
                      </label>
                    ) : null}
                    {badCount || problems.includes(`url:${c.channel}`) ? (
                      <p className="error-text cp-why" role="alert">
                        {badCount ? t('problem.count') : t('problem.link')}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </>
          )}
        </section>
        {post ? (
          <section className="cp-sec row between">
            <h3 className="h3">{t('panel.rating')}</h3>
            <Stars
              value={draft.rating}
              label={t('panel.rating')}
              onChange={ro ? undefined : (rating) => set({ rating })}
            />
          </section>
        ) : null}
        {post ? (
          <p className="cp-sub">
            {t('panel.changed', {
              date: f.date(post.updatedAt, { day: 'numeric', month: 'long', year: 'numeric' }),
            })}
          </p>
        ) : null}
        <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      </form>
    </Drawer>
  );
}
