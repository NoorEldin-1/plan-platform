'use client';

import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import {
  Avatar,
  AvatarGroup,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  Input,
  Kbd,
  LoadingState,
  Menu,
  Modal,
  NoAccessState,
  Popover,
  Progress,
  Radio,
  RadioGroup,
  Segmented,
  Select,
  Skeleton,
  Switch,
  Tabs,
  Textarea,
  Tooltip,
  useConfirm,
  useToast,
  type BadgeTone,
} from '@plan/ui';

const SECTIONS = [
  'tokens',
  'buttons',
  'badges',
  'avatars',
  'progress',
  'cards',
  'forms',
  'select',
  'toggles',
  'navigation',
  'floating',
  'overlays',
  'states',
] as const;

const SWATCHES = [
  'bg',
  'shell',
  'surface',
  'surface-2',
  'surface-3',
  'ink',
  'muted',
  'line',
  'brand',
  'green',
  'amber',
  'red',
  'violet',
  'teal',
] as const;

function Section({
  id,
  title,
  desc,
  children,
}: {
  id: string;
  title: string;
  desc?: string;
  children: ReactNode;
}) {
  return (
    <section className="ds-sec" id={id} aria-labelledby={`${id}-h`}>
      <div className="ds-sec-head">
        <h2 className="ds-h2" id={`${id}-h`}>
          {title}
        </h2>
        {desc ? <p className="ds-desc">{desc}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ds-row" role="group" aria-label={label}>
      <div className="ds-row-l" aria-hidden="true">
        {label}
      </div>
      <div className="row wrap">{children}</div>
    </div>
  );
}

/** Design-system gallery: every @plan/ui component in all of its states. */
export function Gallery() {
  const t = useTranslations('gallery');
  const toast = useToast();
  const confirm = useConfirm();
  const [modal, setModal] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmResult, setConfirmResult] = useState('');
  const [status, setStatus] = useState('todo');
  const [priority, setPriority] = useState('normal');
  const [seg, setSeg] = useState('week');

  const options = [
    { value: 'todo', label: t('opt.todo') },
    { value: 'doing', label: t('opt.doing') },
    { value: 'blocked', label: t('opt.blocked'), disabled: true },
    { value: 'done', label: t('opt.done') },
  ];
  const tones: BadgeTone[] = ['gray', 'blue', 'green', 'amber', 'red', 'violet', 'teal', 'dark'];

  return (
    <div className="ds-layout">
      <nav className="ds-toc" aria-label={t('toc')}>
        <div className="eyebrow ds-toc-h">{t('toc')}</div>
        <ol>
          {SECTIONS.map((s, i) => (
            <li key={s}>
              <a className="ds-toc-a" href={`#${s}`}>
                <span className="ds-toc-n">{String(i + 1).padStart(2, '0')}</span>
                {t(`sections.${s}`)}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className="ds-main">
        <div className="page-head">
          <div>
            <div className="eyebrow">{t('eyebrow')}</div>
            <h1>{t('title')}</h1>
            <p>{t('sub')}</p>
          </div>
        </div>

        <Section id="tokens" title={t('sections.tokens')} desc={t('desc.tokens')}>
          <div className="ds-sw-grid">
            {SWATCHES.map((s) => (
              <div className="ds-sw" key={s} style={{ cursor: 'default' }}>
                <span className="ds-sw-chips">
                  <span style={{ background: `var(--${s})` }} />
                </span>
                <span className="ds-sw-n mono">--{s}</span>
                <span className="ds-sw-v">{t('themeAware')}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section id="buttons" title={t('sections.buttons')} desc={t('desc.buttons')}>
          <Row label={t('rows.variants')}>
            <Button>{t('sample.default')}</Button>
            <Button variant="dark">{t('sample.dark')}</Button>
            <Button variant="primary">{t('sample.primary')}</Button>
            <Button variant="ghost">{t('sample.ghost')}</Button>
            <Button variant="danger">{t('sample.danger')}</Button>
          </Row>
          <Row label={t('rows.sizes')}>
            <Button size="sm">{t('sample.small')}</Button>
            <Button>{t('sample.medium')}</Button>
            <Button size="lg">{t('sample.large')}</Button>
          </Row>
          <Row label={t('rows.withIcon')}>
            <Button icon="plus" variant="dark">
              {t('sample.create')}
            </Button>
            <Button iconOnly icon="settings" aria-label={t('sample.settings')} />
            <Button iconOnly variant="ghost" icon="more" aria-label={t('sample.more')} />
          </Row>
          <Row label={t('rows.states')}>
            <Button loading>{t('sample.saving')}</Button>
            <Button disabled>{t('sample.disabled')}</Button>
            <Button variant="dark" disabled>
              {t('sample.disabled')}
            </Button>
          </Row>
        </Section>

        <Section id="badges" title={t('sections.badges')} desc={t('desc.badges')}>
          <Row label={t('rows.tones')}>
            {tones.map((tone) => (
              <Badge key={tone} tone={tone}>
                {t(`tones.${tone}`)}
              </Badge>
            ))}
          </Row>
          <Row label={t('rows.withDot')}>
            <Badge tone="green" dot>
              {t('sample.onTrack')}
            </Badge>
            <Badge tone="amber" dot>
              {t('sample.atRisk')}
            </Badge>
            <Badge tone="red" dot>
              {t('sample.blocked')}
            </Badge>
          </Row>
          <Row label={t('rows.kbd')}>
            <Kbd>[</Kbd>
            <Kbd>⌘K</Kbd>
          </Row>
        </Section>

        <Section id="avatars" title={t('sections.avatars')} desc={t('desc.avatars')}>
          <Row label={t('rows.sizes')}>
            <Avatar name={t('sample.person1')} size="sm" color="#2563EB" />
            <Avatar name={t('sample.person1')} color="#2563EB" />
            <Avatar name={t('sample.person1')} size="lg" color="#2563EB" />
          </Row>
          <Row label={t('rows.group')}>
            <AvatarGroup
              max={3}
              people={[
                { name: t('sample.person1'), color: '#2563EB' },
                { name: t('sample.person2'), color: '#7C3AED' },
                { name: t('sample.person3'), color: '#0F766E' },
                { name: t('sample.person4'), color: '#B45309' },
                { name: t('sample.person5'), color: '#DB2777' },
              ]}
            />
          </Row>
        </Section>

        <Section id="progress" title={t('sections.progress')} desc={t('desc.progress')}>
          <div className="grid g2">
            <Progress value={0.68} label={t('sample.progressInk')} />
            <Progress value={0.32} brand label={t('sample.progressBrand')} />
          </div>
        </Section>

        <Section id="cards" title={t('sections.cards')} desc={t('desc.cards')}>
          <div className="grid g3">
            <Card
              title={t('sample.cardTitle')}
              sub={t('sample.cardSub')}
              actions={<Button size="sm">{t('sample.open')}</Button>}
            >
              <p className="muted" style={{ margin: 0 }}>
                {t('sample.cardBody')}
              </p>
            </Card>
            <Card inset title={t('sample.cardInset')}>
              <p className="muted" style={{ margin: 0 }}>
                {t('sample.cardBody')}
              </p>
            </Card>
            <Card flat>
              <p className="muted" style={{ margin: 0 }}>
                {t('sample.cardFlat')}
              </p>
            </Card>
          </div>
        </Section>

        <Section id="forms" title={t('sections.forms')} desc={t('desc.forms')}>
          <div className="form-grid">
            <Field label={t('sample.title')} hint={t('sample.hint')} required>
              <Input placeholder={t('sample.placeholder')} />
            </Field>
            <Field label={t('sample.titleError')} error={t('sample.errorText')} required>
              <Input defaultValue="" />
            </Field>
            <Field label={t('sample.disabled')} disabled>
              <Input defaultValue={t('sample.disabledValue')} />
            </Field>
            <Field label={t('sample.notes')} hint={t('sample.hint')}>
              <Textarea placeholder={t('sample.placeholder')} />
            </Field>
            <Field label={t('sample.notesError')} error={t('sample.errorText')}>
              <Textarea defaultValue="x" />
            </Field>
          </div>
        </Section>

        <Section id="select" title={t('sections.select')} desc={t('desc.select')}>
          <div className="form-grid">
            <Field label={t('sample.status')}>
              <Select
                options={options}
                value={status}
                onChange={setStatus}
                placeholder={t('sample.choose')}
              />
            </Field>
            <Field label={t('sample.placeholderSelect')}>
              <Select options={options} placeholder={t('sample.choose')} />
            </Field>
            <Field label={t('sample.statusError')} error={t('sample.errorText')}>
              <Select options={options} placeholder={t('sample.choose')} />
            </Field>
            <Field label={t('sample.disabled')} disabled>
              <Select options={options} defaultValue="done" />
            </Field>
          </div>
        </Section>

        <Section id="toggles" title={t('sections.toggles')} desc={t('desc.toggles')}>
          <div className="grid g3">
            <div className="col">
              <Checkbox label={t('sample.checkbox')} />
              <Checkbox label={t('sample.checked')} defaultChecked />
              <Checkbox label={t('sample.indeterminate')} indeterminate />
              <Checkbox label={t('sample.disabled')} disabled />
              <Checkbox label={t('sample.checkboxError')} error={t('sample.errorText')} />
            </div>
            <div className="col">
              <Switch label={t('sample.switch')} />
              <Switch label={t('sample.checked')} defaultChecked />
              <Switch label={t('sample.disabled')} disabled />
            </div>
            <RadioGroup aria-label={t('sample.priority')} value={priority} onChange={setPriority}>
              <Radio value="low" label={t('opt.low')} />
              <Radio value="normal" label={t('opt.normal')} />
              <Radio value="high" label={t('opt.high')} />
              <Radio value="urgent" label={t('sample.disabled')} disabled />
            </RadioGroup>
          </div>
        </Section>

        <Section id="navigation" title={t('sections.navigation')} desc={t('desc.navigation')}>
          <Row label={t('rows.segmented')}>
            <Segmented
              aria-label={t('rows.segmented')}
              value={seg}
              onChange={setSeg}
              items={[
                { value: 'day', label: t('opt.day') },
                { value: 'week', label: t('opt.week') },
                { value: 'month', label: t('opt.month') },
              ]}
            />
          </Row>
          <Tabs
            aria-label={t('rows.tabs')}
            items={[
              {
                id: 'overview',
                label: t('opt.overview'),
                content: <p className="muted">{t('sample.tabBody1')}</p>,
              },
              {
                id: 'tasks',
                label: t('opt.tasks'),
                content: <p className="muted">{t('sample.tabBody2')}</p>,
              },
              {
                id: 'files',
                label: t('opt.files'),
                content: <p className="muted">{t('sample.tabBody3')}</p>,
              },
            ]}
          />
        </Section>

        <Section id="floating" title={t('sections.floating')} desc={t('desc.floating')}>
          <Row label={t('rows.floating')}>
            <Tooltip content={t('sample.tooltip')}>
              <Button>{t('sample.hover')}</Button>
            </Tooltip>
            <Popover
              label={t('sample.popover')}
              trigger={<Button>{t('sample.popover')}</Button>}
              width={260}
            >
              <div className="col" style={{ padding: 8 }}>
                <b>{t('sample.popoverTitle')}</b>
                <span className="muted">{t('sample.popoverBody')}</span>
                <Button size="sm" variant="dark">
                  {t('sample.apply')}
                </Button>
              </div>
            </Popover>
            <Menu
              label={t('sample.menu')}
              trigger={
                <Button iconOnly aria-label={t('sample.menu')}>
                  <Icon name="more" />
                </Button>
              }
              items={[
                { id: 'edit', label: t('sample.edit'), icon: 'edit' },
                { id: 'copy', label: t('sample.duplicate'), icon: 'copy' },
                { id: 'off', label: t('sample.archive'), icon: 'folder', disabled: true },
                { type: 'separator', id: 's' },
                { id: 'del', label: t('sample.delete'), icon: 'trash', danger: true },
              ]}
            />
          </Row>
        </Section>

        <Section id="overlays" title={t('sections.overlays')} desc={t('desc.overlays')}>
          <Row label={t('rows.overlays')}>
            <Button onClick={() => setModal(true)}>{t('sample.openModal')}</Button>
            <Button onClick={() => setDrawer(true)}>{t('sample.openDrawer')}</Button>
            <Button onClick={() => toast(t('sample.toastText'), { tone: 'green' })}>
              {t('sample.showToast')}
            </Button>
            <Button onClick={() => toast(t('sample.toastError'), { tone: 'red', icon: 'alert' })}>
              {t('sample.showToastError')}
            </Button>
          </Row>
          <Row label={t('rows.confirm')}>
            <Button onClick={() => setConfirmOpen(true)} data-testid="confirm-basic">
              {t('sample.confirmBasic')}
            </Button>
            <Button
              variant="danger"
              data-testid="confirm-hook"
              onClick={async () => {
                const ok = await confirm({
                  title: t('sample.confirmTypedTitle'),
                  text: t('sample.confirmTypedText'),
                  danger: true,
                  typedWord: 'DELETE',
                  confirmLabel: t('sample.delete'),
                });
                setConfirmResult(ok ? t('sample.confirmed') : t('sample.cancelled'));
              }}
            >
              {t('sample.confirmTyped')}
            </Button>
            {confirmResult ? (
              <span className="muted" role="status" data-testid="confirm-result">
                {confirmResult}
              </span>
            ) : null}
          </Row>
        </Section>

        <Section id="states" title={t('sections.states')} desc={t('desc.states')}>
          <div className="ds-states">
            <div className="ds-st">
              <div className="ds-st-l">{t('states.loading')}</div>
              <Card>
                <LoadingState rows={4} label={t('states.loading')} />
                <div style={{ marginTop: 12 }}>
                  <Skeleton width="40%" height={28} />
                </div>
              </Card>
            </div>
            <div className="ds-st">
              <div className="ds-st-l">{t('states.empty')}</div>
              <Card>
                <EmptyState
                  title={t('states.emptyTitle')}
                  description={t('states.emptyText')}
                  action={
                    <Button variant="dark" size="sm">
                      {t('sample.create')}
                    </Button>
                  }
                />
              </Card>
            </div>
            <div className="ds-st">
              <div className="ds-st-l">{t('states.error')}</div>
              <Card>
                <ErrorState
                  title={t('states.errorTitle')}
                  description={t('states.errorText')}
                  onRetry={() => toast(t('states.retrying'))}
                  retryLabel={t('states.retry')}
                />
              </Card>
            </div>
            <div className="ds-st">
              <div className="ds-st-l">{t('states.noAccess')}</div>
              <Card>
                <NoAccessState
                  title={t('states.noAccessTitle')}
                  description={t('states.noAccessText')}
                />
              </Card>
            </div>
          </div>
        </Section>
      </div>

      <Modal
        open={modal}
        onClose={() => setModal(false)}
        title={t('sample.modalTitle')}
        closeLabel={t('close')}
        footer={
          <>
            <Button onClick={() => setModal(false)}>{t('cancel')}</Button>
            <Button
              variant="dark"
              onClick={() => {
                setModal(false);
                toast(t('sample.toastText'), { tone: 'green' });
              }}
            >
              {t('sample.save')}
            </Button>
          </>
        }
      >
        <Field label={t('sample.title')}>
          <Input placeholder={t('sample.placeholder')} />
        </Field>
      </Modal>

      <Drawer
        open={drawer}
        onClose={() => setDrawer(false)}
        title={t('sample.drawerTitle')}
        closeLabel={t('close')}
        footer={
          <Button variant="dark" onClick={() => setDrawer(false)}>
            {t('sample.save')}
          </Button>
        }
      >
        <Field label={t('sample.notes')}>
          <Textarea placeholder={t('sample.placeholder')} />
        </Field>
      </Drawer>

      <ConfirmDialog
        open={confirmOpen}
        title={t('sample.confirmTitle')}
        text={t('sample.confirmText')}
        confirmLabel={t('sample.confirmOk')}
        labels={{ confirm: t('confirm'), cancel: t('cancel'), close: t('close') }}
        onConfirm={() => {
          setConfirmOpen(false);
          setConfirmResult(t('sample.confirmed'));
        }}
        onCancel={() => {
          setConfirmOpen(false);
          setConfirmResult(t('sample.cancelled'));
        }}
      />
    </div>
  );
}
