'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Field, Icon, Input, Segmented, useToast } from '@plan/ui';
import { listDocumentTitlesAction } from '../../app/(shell)/knowledge/actions';
import type { OutputLink, ProcedureStage } from '../../lib/api/procedures';
import { Select } from '../controls';
import { downloadLinkAction } from '../files/actions';
import { FilePicker } from './file-picker';
import { linkProblem } from './link-problem';

/** What an output is linked to, opened from its own name. */
export function OutputTarget({ output: o }: { output: ProcedureStage['outputs'][number] }) {
  const t = useTranslations('procedures.tab');
  const toast = useToast();
  if (o.linkKind === 'url' && o.url) {
    return (
      <a href={o.url} target="_blank" rel="noreferrer noopener" className="rq-target">
        <Icon name="link" size={14} />
        <bdi>{o.url.replace(/^https:\/\//, '')}</bdi>
      </a>
    );
  }
  if (o.linkKind === 'knowledge' && o.knowledgeDocumentId) {
    return (
      <a href={`/knowledge/${encodeURIComponent(o.knowledgeDocumentId)}`} className="rq-target">
        <Icon name="book" size={14} />
        <bdi>{o.linkTitle ?? t('knowledgePage')}</bdi>
      </a>
    );
  }
  if (o.linkKind === 'file' && o.fileId) {
    const id = o.fileId;
    const open = async () => {
      const res = await downloadLinkAction(id);
      if (res.ok) window.location.assign(res.data.url);
      else toast(t('fileUnavailable'), { tone: 'amber', icon: 'lock' });
    };
    return (
      <button type="button" className="rq-target" onClick={() => void open()}>
        <Icon name="file" size={14} />
        <bdi>{o.linkTitle ?? t('fileLinked')}</bdi>
      </button>
    );
  }
  return null;
}

/** Links an output to a web address, a knowledge page or a project file, picked by name. */
export function OutputLinker({
  projectId,
  busy,
  onSave,
  onCancel,
}: {
  projectId: string;
  busy: boolean;
  onSave: (link: OutputLink) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('procedures.tab');
  const [kind, setKind] = useState<OutputLink['linkKind']>('url');
  const [target, setTarget] = useState('');
  const [problem, setProblem] = useState<ReturnType<typeof linkProblem>>(null);
  const [pages, setPages] = useState<{ id: string; title: string }[] | null>(null);

  useEffect(() => {
    if (kind !== 'knowledge') return;
    let live = true;
    void listDocumentTitlesAction().then((res) => {
      if (live) setPages(res.ok ? res.data : []);
    });
    return () => {
      live = false;
    };
  }, [kind]);

  const pick = (value: string) => {
    setTarget(value);
    setProblem(null);
  };
  const save = () => {
    const value = target.trim();
    // Say why instead of a silently disabled button: nothing chosen, or not an https address.
    const why = linkProblem(kind, value);
    setProblem(why);
    if (why) return;
    void onSave(
      kind === 'url'
        ? { linkKind: 'url', url: value }
        : kind === 'knowledge'
          ? { linkKind: 'knowledge', knowledgePageId: value }
          : { linkKind: 'file', fileId: value },
    );
  };

  return (
    <div className="rq-linker" data-testid="output-linker">
      <Segmented
        aria-label={t('linkKind')}
        value={kind}
        onChange={(v) => {
          setKind(v as OutputLink['linkKind']);
          pick('');
        }}
        items={(['url', 'knowledge', 'file'] as const).map((k) => ({
          value: k,
          label: t(`kind.${k}`),
        }))}
      />
      {kind === 'url' ? (
        <Field label={t('url')}>
          <Input
            value={target}
            onChange={(e) => pick(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
            }}
            inputMode="url"
            dir="ltr"
            placeholder="https://"
            autoFocus
            aria-invalid={problem ? true : undefined}
            data-testid="link-target"
          />
        </Field>
      ) : kind === 'knowledge' ? (
        <Field label={t('kind.knowledge')}>
          <Select
            value={target}
            onChange={pick}
            options={[
              {
                value: '',
                label: t(pages === null ? 'loading' : pages.length ? 'choosePage' : 'noPages'),
              },
              ...(pages ?? []).map((d) => ({ value: d.id, label: d.title })),
            ]}
            testId="link-page"
          />
        </Field>
      ) : (
        <FilePicker projectId={projectId} value={target} onChange={pick} testId="link" />
      )}
      {problem ? (
        <p className="rq-error" role="alert" data-testid="link-error">
          {t(problem)}
        </p>
      ) : null}
      <div className="rq-linker-acts">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button size="sm" variant="dark" disabled={busy} onClick={save} data-testid="link-save">
          {t('save')}
        </Button>
      </div>
    </div>
  );
}
