'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState, useTransition, type CSSProperties } from 'react';
import { Button, EmptyState, Field, Input, Modal, Textarea, useConfirm, useToast } from '@plan/ui';
import { PLAN_CHANNELS, type PlanChannel } from '@plan/validation';
import {
  archiveIdeaAction,
  convertIdeaAction,
  createIdeaAction,
  updateIdeaAction,
} from '../../app/(shell)/studio/plan/actions';
import type { ActionResult } from '../../lib/api/org';
import type { PlanIdea, PlanIdeaPage } from '../../lib/api/content-plan';
import { useFormat } from '../../lib/use-format';
import { DatePicker, Select, TimeField } from '../controls';
import { Platforms } from './bits';
import { CHANNEL_INFO } from './plan-logic';
import type { PlanPeople } from './post-drawer';
import { attempt, usePlanErrors, useProjectName } from './use-plan';

/** The idea bank: thoughts without a date, each one click away from being a post. */
export function IdeasBoard({
  page,
  projects,
  today,
}: {
  page: PlanIdeaPage;
  projects: PlanPeople[];
  today: string;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const errors = usePlanErrors();
  const projectName = useProjectName();
  const [title, setTitle] = useState('');
  const [editing, setEditing] = useState<PlanIdea | null>(null);
  const [turning, setTurning] = useState<PlanIdea | null>(null);
  const [busy, setBusy] = useState(false);
  const [moving, startMove] = useTransition();
  const sending = useRef(false);
  const { canWrite } = page;
  const pages = Math.ceil(page.total / page.pageSize);

  /** Runs one write; a second click while it runs does nothing. */
  const send = async <T,>(action: () => Promise<ActionResult<T>>): Promise<T | null> => {
    if (sending.current) return null;
    sending.current = true;
    setBusy(true);
    const res = await attempt(action);
    sending.current = false;
    setBusy(false);
    if (res.ok) return res.data;
    errors.fail(res.error);
    if (['STALE_VERSION', 'IDEA_NOT_OPEN'].includes(res.error.code) || res.error.status === 404)
      router.refresh();
    return null;
  };
  const add = async () => {
    const text = title.trim();
    if (!text) return;
    if (await send(() => createIdeaAction({ title: text }))) {
      setTitle('');
      startMove(() => router.refresh());
    }
  };
  const archive = async (idea: PlanIdea) => {
    const ok = await confirm({
      title: t('ideas.archiveTitle'),
      text: t('ideas.archiveText', { title: idea.title }),
      confirmLabel: t('ideas.archive'),
      cancelLabel: t('cancel'),
      danger: true,
    });
    if (!ok || !(await send(() => archiveIdeaAction(idea.id, idea.version)))) return;
    toast(t('ideas.archived'), { tone: 'green', icon: 'check' });
    startMove(() => router.refresh());
  };

  return (
    <div className="cp" data-testid="idea-bank" aria-busy={moving}>
      {canWrite ? (
        <form
          className="cp-quick"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Input
            dir="auto"
            maxLength={300}
            placeholder={t('ideas.placeholder')}
            aria-label={t('ideas.new')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Button type="submit" variant="dark" disabled={busy || !title.trim()}>
            {t('ideas.add')}
          </Button>
        </form>
      ) : null}
      {page.items.length === 0 ? (
        <EmptyState
          icon="sparkles"
          title={t('ideas.emptyTitle')}
          description={canWrite ? t('ideas.emptyText') : undefined}
        />
      ) : (
        <ul className="cp-ideas">
          {page.items.map((idea) => (
            <li key={idea.id} className="cp-idea" data-testid="plan-idea">
              <h3 dir="auto">{idea.title}</h3>
              {idea.details ? <p dir="auto">{idea.details}</p> : <span className="cp-grow" />}
              <Platforms channels={idea.channels.map((channel) => ({ channel }))} />
              <div className="cp-idea-foot">
                <span className="muted">
                  <bdi>
                    {idea.projectId ? (projectName(idea) ?? t('hiddenProject')) : t('companyPlan')}
                  </bdi>
                  {idea.product ? (
                    <>
                      {t('comma')} <bdi>{idea.product}</bdi>
                    </>
                  ) : null}
                </span>
                {canWrite ? (
                  <span className="row gap-sm">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="edit"
                      iconOnly
                      aria-label={t('ideas.editOne', { title: idea.title })}
                      onClick={() => setEditing(idea)}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="trash"
                      iconOnly
                      aria-label={t('ideas.archiveOne', { title: idea.title })}
                      onClick={() => void archive(idea)}
                    />
                    <Button size="sm" onClick={() => setTurning(idea)}>
                      {t('ideas.turn')}
                    </Button>
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <div className="cp-foot">
          <span className="cp-pager">
            <Button
              size="sm"
              disabled={page.page <= 1}
              onClick={() => router.push(`/studio/plan/ideas?page=${page.page - 1}`)}
            >
              {t('previousPage')}
            </Button>
            <span>{t('pageOf', { page: f.num(page.page), pages: f.num(pages) })}</span>
            <Button
              size="sm"
              disabled={page.page >= pages}
              onClick={() => router.push(`/studio/plan/ideas?page=${page.page + 1}`)}
            >
              {t('nextPage')}
            </Button>
          </span>
        </div>
      ) : null}
      {editing ? (
        <EditIdea
          key={editing.id}
          idea={editing}
          projects={projects}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            if (!(await send(() => updateIdeaAction(editing.id, editing.version, patch)))) return;
            setEditing(null);
            toast(t('saved'), { tone: 'green', icon: 'check' });
            startMove(() => router.refresh());
          }}
        />
      ) : null}
      {turning ? (
        <TurnIdea
          key={turning.id}
          idea={turning}
          today={today}
          busy={busy}
          onClose={() => setTurning(null)}
          onTurn={async (plannedDate, plannedTime) => {
            const post = await send(() =>
              convertIdeaAction(turning.id, {
                expectedVersion: turning.version,
                plannedDate,
                plannedTime: plannedTime || null,
              }),
            );
            if (!post) return;
            router.push(`/studio/plan?month=${post.plannedDate.slice(0, 7)}&post=${post.id}`);
          }}
        />
      ) : null}
    </div>
  );
}

function EditIdea({
  idea,
  projects,
  busy,
  onClose,
  onSave,
}: {
  idea: PlanIdea;
  projects: PlanPeople[];
  busy: boolean;
  onClose: () => void;
  onSave: (patch: {
    title: string;
    details: string;
    channels: PlanChannel[];
    projectId: string | null;
    product: string | null;
  }) => Promise<void>;
}) {
  const t = useTranslations('contentPlan');
  const projectName = useProjectName();
  const [title, setTitle] = useState(idea.title);
  const [details, setDetails] = useState(idea.details);
  const [channels, setChannels] = useState(idea.channels);
  const [projectId, setProjectId] = useState(idea.projectId ?? '');
  const [product, setProduct] = useState(idea.product ?? '');
  const options = projects.map((p) => ({ value: p.id, label: p.name }));
  if (idea.projectId && !projects.some((p) => p.id === idea.projectId))
    options.push({ value: idea.projectId, label: projectName(idea) ?? t('hiddenProject') });
  return (
    <Modal
      open
      onClose={onClose}
      title={t('ideas.editTitle')}
      closeLabel={t('close')}
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="dark"
            loading={busy}
            disabled={!title.trim()}
            onClick={() =>
              void onSave({
                title: title.trim(),
                details: details.trim(),
                channels,
                projectId: projectId || null,
                product: product.trim() || null,
              })
            }
          >
            {t('save')}
          </Button>
        </>
      }
    >
      <div className="cp-form">
        <Field label={t('ideas.idea')} required>
          <Input
            dir="auto"
            maxLength={300}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field label={t('ideas.details')}>
          <Textarea
            dir="auto"
            rows={4}
            maxLength={4000}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
          />
        </Field>
        <div className="field" role="group" aria-label={t('columns.channels')}>
          <span className="label">{t('columns.channels')}</span>
          <div className="cp-pick">
            {PLAN_CHANNELS.map((c) => (
              <button
                key={c}
                type="button"
                className="chip"
                style={{ '--c': CHANNEL_INFO[c].color } as CSSProperties}
                aria-pressed={channels.includes(c)}
                onClick={() =>
                  setChannels((now) =>
                    PLAN_CHANNELS.filter((x) => (x === c ? !now.includes(x) : now.includes(x))),
                  )
                }
              >
                <i aria-hidden="true" />
                <bdi>{CHANNEL_INFO[c].name}</bdi>
              </button>
            ))}
          </div>
        </div>
        <div className="cp-two">
          <Field label={t('panel.plan')}>
            <Select
              value={projectId}
              emptyOption={t('companyPlan')}
              options={options}
              onChange={setProjectId}
            />
          </Field>
          <Field label={t('panel.product')}>
            <Input
              dir="auto"
              maxLength={120}
              value={product}
              onChange={(e) => setProduct(e.target.value)}
            />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

function TurnIdea({
  idea,
  today,
  busy,
  onClose,
  onTurn,
}: {
  idea: PlanIdea;
  today: string;
  busy: boolean;
  onClose: () => void;
  onTurn: (date: string, time: string) => Promise<void>;
}) {
  const t = useTranslations('contentPlan');
  const [date, setDate] = useState(today);
  const [time, setTime] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      title={t('ideas.turnTitle')}
      closeLabel={t('close')}
      width="460px"
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="dark"
            loading={busy}
            disabled={!date}
            onClick={() => void onTurn(date, time)}
          >
            {t('ideas.turn')}
          </Button>
        </>
      }
    >
      <div className="cp-form">
        <p className="muted" dir="auto">
          {idea.title}
        </p>
        <div className="cp-two">
          <Field label={t('columns.date')} required>
            <DatePicker value={date} onChange={setDate} clearable={false} />
          </Field>
          <Field label={t('columns.time')}>
            <TimeField value={time} onChange={setTime} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
