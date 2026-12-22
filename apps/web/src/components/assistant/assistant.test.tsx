// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import {
  contextFromPath,
  createSseParser,
  resultLink,
  type AssistantAction,
} from '../../lib/api/assistant';

const session = {
  mock: false,
  featureFlags: ['ai', 'ai.agent'] as string[],
  permissions: ['ai.use'] as string[],
  csrfToken: 'csrf-1',
};
vi.mock('../../lib/session-context', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/projects/0f8fad5b-d9cb-469f-a165-70867728950e/list',
}));
vi.mock('../../app/assistant/actions', () => ({
  listConversationsAction: vi.fn(async () => ({ ok: true, data: [] })),
  createConversationAction: vi.fn(async () => ({
    ok: true,
    data: { id: 'c1', title: 'New conversation', createdAt: '', updatedAt: '' },
  })),
  getConversationAction: vi.fn(),
  confirmActionAction: vi.fn(),
  rejectActionAction: vi.fn(),
}));

import { confirmActionAction, rejectActionAction } from '../../app/assistant/actions';
import { Assistant, assistantEnabled, failureCode, threadFrom } from './assistant';

const wrap = (ui: ReactNode, locale: 'en' | 'ar' = 'en') =>
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'en' ? en : ar}
      onError={(e) => {
        throw e;
      }}
    >
      {ui}
    </NextIntlClientProvider>,
  );

const action = (over: Partial<AssistantAction> = {}): AssistantAction => ({
  id: 'a1',
  conversationId: 'c1',
  tool: 'create_task',
  args: { projectId: 'p1', title: 'Write the brief' },
  summary: 'create task (title: Write the brief)',
  status: 'pending',
  result: null,
  expiresAt: '2026-12-21T10:15:00.000Z',
  createdAt: '2026-12-21T10:00:00.000Z',
  decidedAt: null,
  ...over,
});

function streamOf(frames: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const enc = new TextEncoder();
      for (const f of frames) c.enqueue(enc.encode(f));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const frame = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

beforeEach(() => {
  session.featureFlags = ['ai', 'ai.agent'];
  session.permissions = ['ai.use'];
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('helpers', () => {
  it('reads the tool error code of a failed action', () => {
    expect(failureCode({ error: 'NOT_FOUND', message: 'x' })).toBe('NOT_FOUND');
    expect(failureCode(null)).toBeNull();
    expect(failureCode({ id: 'x' })).toBeNull();
  });

  it('parses SSE frames across chunk boundaries and skips unknown or broken ones', () => {
    const parse = createSseParser();
    expect(parse('event: token\ndata: {"te')).toEqual([]);
    expect(parse('xt":"hi"}\n\nevent: nope\ndata: {}\n\nevent: done\ndata: {bad\n\n')).toEqual([
      { type: 'token', text: 'hi' },
    ]);
    expect(parse('event: done\r\ndata: {"conversationId":"c","steps":1}\r\n\r\n')).toEqual([
      { type: 'done', conversationId: 'c', steps: 1 },
    ]);
  });

  it('reads the page context and the result link', () => {
    expect(
      contextFromPath(
        '/projects/0F8FAD5B-D9CB-469F-A165-70867728950E/tasks/1f8fad5b-d9cb-469f-a165-70867728950e',
      ),
    ).toEqual({
      route:
        '/projects/0F8FAD5B-D9CB-469F-A165-70867728950E/tasks/1f8fad5b-d9cb-469f-a165-70867728950e',
      projectId: '0f8fad5b-d9cb-469f-a165-70867728950e',
      taskId: '1f8fad5b-d9cb-469f-a165-70867728950e',
    });
    expect(contextFromPath('/dashboard')).toEqual({ route: '/dashboard' });
    expect(resultLink('create_task', { data: { id: 't1' } })).toBe('/tasks/t1');
    expect(resultLink('log_time', { data: { id: 'x' } })).toBeNull();
    expect(resultLink('create_task', null)).toBeNull();
  });

  it('needs ai, ai.agent and ai.use', () => {
    expect(assistantEnabled(['ai', 'ai.agent'], ['ai.use'])).toBe(true);
    expect(assistantEnabled(['ai'], ['ai.use'])).toBe(false);
    expect(assistantEnabled(['ai.agent'], ['ai.use'])).toBe(false);
    expect(assistantEnabled(['ai', 'ai.agent'], ['task.read'])).toBe(false);
  });

  it('rebuilds a stored thread with chips and cards in time order', () => {
    const items = threadFrom({
      conversation: { id: 'c1', title: 't', createdAt: '', updatedAt: '' },
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: 'hi',
          toolName: null,
          ok: null,
          actionId: null,
          createdAt: '2026-12-21T09:59:00.000Z',
        },
        {
          id: 'm2',
          role: 'tool',
          text: null,
          toolName: 'get_task',
          ok: true,
          actionId: null,
          createdAt: '2026-12-21T09:59:30.000Z',
        },
        {
          id: 'm3',
          role: 'tool',
          text: null,
          toolName: 'create_task',
          ok: true,
          actionId: null,
          createdAt: '2026-12-21T10:00:00.500Z',
        },
        {
          id: 'm4',
          role: 'tool',
          text: 'done',
          toolName: 'create_task',
          ok: true,
          actionId: 'a1',
          createdAt: '2026-12-21T10:01:00.000Z',
        },
        {
          id: 'm5',
          role: 'assistant',
          text: 'Created.',
          toolName: null,
          ok: null,
          actionId: null,
          createdAt: '2026-12-21T10:01:01.000Z',
        },
      ],
      actions: [action({ status: 'confirmed' })],
    });
    expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'action', 'assistant']);
  });
});

describe('Assistant', () => {
  it('is hidden without the flag or the permission', () => {
    session.featureFlags = ['ai'];
    wrap(<Assistant />);
    expect(screen.queryByRole('button', { name: /Ask Plane/ })).toBeNull();
  });

  it('opens with Alt+J, streams an answer with tool chips, and confirms an action card', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () =>
      streamOf([
        frame('tool_call', { name: 'get_project', args: {} }),
        frame('tool_result', { name: 'get_project', ok: true }),
        frame('tool_call', { name: 'create_task', args: {} }),
        frame('action_pending', { action: action() }),
        frame('done', { conversationId: 'c1', steps: 2 }),
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(confirmActionAction).mockResolvedValue({
      ok: true,
      data: {
        action: action({ status: 'confirmed', result: { data: { id: 't9' } } }),
        followUp: 'Created it.',
      },
    });
    wrap(<Assistant />);
    await user.keyboard('{Alt>}j{/Alt}');
    const input = await screen.findByRole('textbox');
    await user.type(input, 'Create a task to write the brief{Enter}');
    expect(await screen.findByText('used: get_project')).toBeTruthy();
    const card = await screen.findByTestId('assistant-action');
    expect(card.textContent).toContain('create task (title: Write the brief)');
    expect(card.textContent).toContain('Waiting');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-1');
    expect(JSON.parse(String(init.body))).toMatchObject({
      conversationId: 'c1',
      locale: 'en',
      context: { projectId: '0f8fad5b-d9cb-469f-a165-70867728950e' },
    });
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(card.getAttribute('data-status')).toBe('confirmed'));
    expect(confirmActionAction).toHaveBeenCalledWith('a1', 'en');
    expect(screen.getByText('Created it.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open/ }).getAttribute('href')).toBe('/tasks/t9');
  });

  it('cancel rejects the action; errors and the daily cap are shown', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          streamOf([frame('action_pending', { action: action() }), frame('done', {})]),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: { code: 'AI_AGENT_DAILY_CAP' } }), { status: 429 }),
        ),
    );
    vi.mocked(rejectActionAction).mockResolvedValue({
      ok: true,
      data: { action: action({ status: 'rejected' }), followUp: null },
    });
    wrap(<Assistant />);
    await user.click(screen.getByRole('button', { name: /Ask Plane/ }));
    await user.type(await screen.findByRole('textbox'), 'do it{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.getByTestId('assistant-action').getAttribute('data-status')).toBe('rejected'),
    );
    await user.type(screen.getByRole('textbox'), 'again{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain("today's limit");
  });

  it('renders in Arabic', async () => {
    const user = userEvent.setup();
    wrap(<Assistant />, 'ar');
    await user.click(screen.getByRole('button', { name: /اسأل Plane/ }));
    expect(await screen.findByText('ما مهامي المتأخرة؟')).toBeTruthy();
  });
});

describe('assistant formatting (VIDEO-7/8)', () => {
  it('renders bold, lists and safe links only', async () => {
    const { Markdown } = await import('./markdown');
    const { container } = render(
      <Markdown
        text={
          '**Phase:** Build\n- one\n- two\n[ok](https://example.com) [bad](javascript:alert(1))'
        }
      />,
    );
    expect(container.querySelector('strong')?.textContent).toBe('Phase:');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('https://example.com');
    expect(container.textContent).not.toContain('**');
  });

  it('keeps only human card fields and has a label for each', async () => {
    const { cardRows, CARD_FIELDS } = await import('./assistant');
    expect(
      cardRows({
        projectId: '0f8fad5b-d9cb-469f-a165-70867728950e',
        title: 'Check',
        dueDate: '2027-01-10',
        tags: ['a'],
      }),
    ).toEqual([
      ['title', 'Check'],
      ['dueDate', '2027-01-10'],
    ]);
    for (const k of CARD_FIELDS) {
      expect((en.assistant.fields as Record<string, string>)[k]).toBeTruthy();
      expect((ar.assistant.fields as Record<string, string>)[k]).toBeTruthy();
    }
    expect(ar.assistant.actionTitleDecided).not.toBe(ar.assistant.actionTitle);
  });
});
