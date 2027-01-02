'use client';

import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  Segmented,
  Tabs,
  useConfirm,
  useToast,
} from '@plan/ui';
import {
  createMcpTokenAction,
  revokeMcpTokenAction,
} from '../../app/(shell)/me/connections/actions';
import type { McpActivity, McpConnection, McpScope, McpToken } from '../../lib/api/mcp-tokens';
import { friendlyClientName } from '../../lib/mcp-client-name';
import { ConnectedAppsCard } from './connected-apps-card';

type Access = 'read' | 'write';
type Days = 30 | 90 | 365;

/** A read-only value (URL, command, token) with a Copy button and a polite status line. */
function CopyBox({ label, value, testId }: { label: string; value: string; testId: string }) {
  const t = useTranslations('mcpServer');
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied('ok');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <div className="mcp-copy">
      <Field label={label}>
        <Input readOnly value={value} className="mono" dir="ltr" data-testid={testId} />
      </Field>
      <div className="row">
        <Button size="sm" onClick={() => void copy()} data-testid={`${testId}-copy`}>
          {t('copy')}
        </Button>
        <span role="status" aria-live="polite" className="muted">
          {copied === 'ok' ? t('copied') : copied === 'failed' ? t('copyFailed') : ''}
        </span>
      </div>
    </div>
  );
}

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="mcp-steps">
      {items.map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ol>
  );
}

/**
 * Connections (`/me/connections`): the organization's MCP address, how to connect Claude (claude.ai, Claude Code,
 * Claude Desktop) or any other MCP client, the apps already connected, and the caller's personal access tokens. A token's raw value is shown
 * once, right after it is created; the API never returns it again. Revoking is immediate.
 */
export function ConnectionsView({
  url,
  connections,
  tokens,
  activity,
}: {
  url: string;
  connections: McpConnection[];
  tokens: McpToken[];
  activity: McpActivity[];
}) {
  const t = useTranslations('mcpServer');
  const format = useFormatter();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState('');
  const [access, setAccess] = useState<Access>('read');
  const [days, setDays] = useState<Days>(90);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ token: string; item: McpToken } | null>(null);
  const [warn, setWarn] = useState(false);

  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const whenTime = (iso: string) =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });
  const now = Date.now();

  async function create(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setError(t('tokens.nameRequired'));
      return;
    }
    setBusy(true);
    setError(null);
    const scopes: McpScope[] = access === 'write' ? ['read', 'write'] : ['read'];
    const r = await createMcpTokenAction({ name: name.trim(), scopes, expiresInDays: days });
    setBusy(false);
    if (!r.ok) {
      setError(t('tokens.createFailed'));
      return;
    }
    setName('');
    setWarn(false);
    setIssued(r.data);
    router.refresh();
  }

  async function revoke(token: McpToken) {
    const ok = await confirm({
      title: t('tokens.revokeTitle', { name: token.name }),
      text: t('tokens.revokeText'),
      confirmLabel: t('tokens.revoke'),
      danger: true,
    });
    if (!ok) return;
    const r = await revokeMcpTokenAction(token.id);
    if (!r.ok) {
      toast(t('tokens.revokeFailed'), { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('tokens.revoked'), { tone: 'green', icon: 'check' });
    router.refresh();
  }

  const status = (k: McpToken): { label: string; tone: 'green' | 'gray' | 'red' } =>
    k.revokedAt
      ? { label: t('tokens.statusRevoked'), tone: 'red' }
      : Date.parse(k.expiresAt) <= now
        ? { label: t('tokens.statusExpired'), tone: 'gray' }
        : { label: t('tokens.statusActive'), tone: 'green' };

  const command = `claude mcp add --transport http plan ${url}`;

  return (
    <div className="mcp-area" data-testid="mcp-connections">
      <Card title={t('url.title')} sub={t('url.sub')}>
        <CopyBox label={t('url.label')} value={url} testId="mcp-url" />
      </Card>

      <Card title={t('clients.title')} sub={t('clients.sub')}>
        <Tabs
          aria-label={t('clients.title')}
          items={[
            {
              id: 'claude-ai',
              label: t('clients.claudeAi'),
              content: (
                <div className="stack">
                  <Steps
                    items={[
                      t('clients.claudeAiSteps.s1'),
                      t('clients.claudeAiSteps.s2'),
                      t('clients.claudeAiSteps.s3'),
                      t('clients.claudeAiSteps.s4'),
                    ]}
                  />
                  <CopyBox label={t('clients.clientId')} value="plan-mcp" testId="mcp-client-id" />
                  <p className="muted">{t('clients.cimdNote')}</p>
                </div>
              ),
            },
            {
              id: 'claude-code',
              label: t('clients.claudeCode'),
              content: (
                <div className="stack">
                  <Steps
                    items={[t('clients.claudeCodeSteps.s1'), t('clients.claudeCodeSteps.s2')]}
                  />
                  <CopyBox label={t('clients.command')} value={command} testId="mcp-command" />
                </div>
              ),
            },
            {
              id: 'claude-desktop',
              label: t('clients.claudeDesktop'),
              content: (
                <Steps items={[t('clients.desktopSteps.s1'), t('clients.desktopSteps.s2')]} />
              ),
            },
            {
              id: 'other',
              label: t('clients.other'),
              content: (
                <div className="stack">
                  <Steps items={[t('clients.otherSteps.s1'), t('clients.otherSteps.s2')]} />
                  <code className="mono mcp-code" dir="ltr">
                    Authorization: Bearer plan_pat_...
                  </code>
                </div>
              ),
            },
          ]}
        />
      </Card>

      <ConnectedAppsCard connections={connections} />

      <Card title={t('tokens.title')} sub={t('tokens.sub')} data-testid="mcp-tokens">
        {tokens.length === 0 ? (
          <EmptyState
            icon="key"
            title={t('tokens.emptyTitle')}
            description={t('tokens.emptyText')}
          />
        ) : (
          <ul className="mcp-list">
            {tokens.map((k) => {
              const s = status(k);
              const live = s.tone === 'green';
              return (
                <li
                  key={k.id}
                  className="mcp-row"
                  data-testid="mcp-token-row"
                  data-status={k.revokedAt ? 'revoked' : live ? 'active' : 'expired'}
                >
                  <div className="mcp-row-main">
                    <div className="row wrap">
                      <strong>{k.name}</strong>
                      <Badge tone={s.tone}>{s.label}</Badge>
                      <Badge tone="gray">
                        {k.scopes.includes('write') ? t('tokens.readWrite') : t('tokens.readOnly')}
                      </Badge>
                    </div>
                    <code className="mono muted" dir="ltr">
                      {k.prefix}…
                    </code>
                    <dl className="mcp-meta">
                      <div>
                        <dt>{t('tokens.created')}</dt>
                        <dd>{when(k.createdAt)}</dd>
                      </div>
                      <div>
                        <dt>{t('tokens.lastUsed')}</dt>
                        <dd>{k.lastUsedAt ? when(k.lastUsedAt) : t('tokens.never')}</dd>
                      </div>
                      <div>
                        <dt>{k.revokedAt ? t('tokens.revokedOn') : t('tokens.expires')}</dt>
                        <dd>{when(k.revokedAt ?? k.expiresAt)}</dd>
                      </div>
                    </dl>
                  </div>
                  {live ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void revoke(k)}
                      aria-label={t('tokens.revokeNamed', { name: k.name })}
                      data-testid="mcp-token-revoke"
                    >
                      {t('tokens.revoke')}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        <form className="mcp-form" onSubmit={create} noValidate>
          <h3 className="h4">{t('tokens.new')}</h3>
          <Field
            label={t('tokens.name')}
            hint={t('tokens.nameHint')}
            error={error ?? undefined}
            required
          >
            <Input
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              data-testid="mcp-token-name"
            />
          </Field>
          <div className="mcp-choice">
            <span className="label" aria-hidden="true">
              {t('tokens.access')}
            </span>
            <Segmented
              aria-label={t('tokens.access')}
              value={access}
              onChange={(v) => setAccess(v as Access)}
              items={[
                { value: 'read', label: t('tokens.readOnly') },
                { value: 'write', label: t('tokens.readWrite') },
              ]}
            />
          </div>
          <div className="mcp-choice">
            <span className="label" aria-hidden="true">
              {t('tokens.expiry')}
            </span>
            <Segmented
              aria-label={t('tokens.expiry')}
              value={String(days)}
              onChange={(v) => setDays(Number(v) as Days)}
              items={[
                { value: '30', label: t('tokens.days', { n: 30 }) },
                { value: '90', label: t('tokens.days', { n: 90 }) },
                { value: '365', label: t('tokens.days', { n: 365 }) },
              ]}
            />
          </div>
          <div>
            <Button type="submit" variant="dark" disabled={busy} data-testid="mcp-token-create">
              {t('tokens.create')}
            </Button>
          </div>
        </form>
      </Card>

      <Card title={t('activity.title')} sub={t('activity.sub')} data-testid="mcp-activity">
        {activity.length === 0 ? (
          <EmptyState
            icon="clock"
            title={t('activity.emptyTitle')}
            description={t('activity.emptyText')}
          />
        ) : (
          <ul className="mcp-list">
            {activity.map((a) => (
              <li key={a.id} className="mcp-row" data-testid="mcp-activity-row">
                <div className="mcp-row-main">
                  <div className="row wrap">
                    <code className="mono" dir="ltr">
                      {a.operation}
                    </code>
                    {a.outcome !== 'success' ? (
                      <Badge tone="red">{t('activity.failed')}</Badge>
                    ) : null}
                  </div>
                  <dl className="mcp-meta">
                    <div>
                      <dt>{t('activity.when')}</dt>
                      <dd>{whenTime(a.at)}</dd>
                    </div>
                    <div>
                      <dt>{t('activity.client')}</dt>
                      <dd dir="auto">
                        {friendlyClientName(a.clientName) ?? t('activity.unknownClient')}
                      </dd>
                    </div>
                  </dl>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal
        open={issued !== null}
        // Shown once: Esc, a click outside and the close button only remind the user to copy it first.
        dismissible={false}
        onClose={() => setWarn(true)}
        closeLabel={t('tokens.secretClose')}
        title={t('tokens.secretTitle')}
        footer={
          <Button
            variant="dark"
            onClick={() => {
              setIssued(null);
              setWarn(false);
            }}
            data-testid="mcp-secret-done"
          >
            {t('tokens.secretDone')}
          </Button>
        }
      >
        {issued ? (
          <div className="stack">
            <p className="muted">{t('tokens.secretText')}</p>
            <CopyBox label={t('tokens.secretLabel')} value={issued.token} testId="mcp-secret" />
            {warn ? (
              <p className="error-text" role="alert" data-testid="mcp-secret-warning">
                {t('tokens.secretWarning')}
              </p>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
