import type { ChatMessageDto, RichDoc } from '@plan/validation';
import { describe, expect, it } from 'vitest';
import {
  MAX,
  NEWEST,
  START,
  STEP,
  buildRows,
  docToText,
  foundIn,
  mentionedIn,
  moveWindow,
  taskIdsIn,
  textToDoc,
  visibleRange,
} from './rows';

const T0 = Date.UTC(2026, 0, 5, 12, 0, 0);
const msg = (seq: number, over: Partial<ChatMessageDto> = {}): ChatMessageDto => ({
  id: `m${seq}`,
  channelId: 'c',
  seq,
  changeNo: seq,
  parentId: null,
  clientId: `k${seq}`,
  author: { userId: 'a', displayName: 'A' },
  body: textToDoc(`t${seq}`),
  text: `t${seq}`,
  version: 1,
  createdAt: new Date(T0 + seq * 1000).toISOString(),
  editedAt: null,
  deletedAt: null,
  replyCount: 0,
  lastReplyAt: null,
  replyUsers: [],
  reactions: [],
  attachments: [],
  pinned: null,
  taskIds: [],
  update: null,
  ...over,
});
const many = (n: number) => Array.from({ length: n }, (_, i) => msg((i + 1) * 2));
const opts = { utc: true, newAfter: null as number | null, me: 'me', hasOlder: false };
const draw = (items: ChatMessageDto[], o: Partial<typeof opts> = {}) =>
  buildRows(items, [0, items.length], { ...opts, ...o });

describe('visibleRange', () => {
  it('starts with the newest part, and shows a short conversation whole', () => {
    expect(visibleRange(many(500), NEWEST, true)).toEqual([500 - START, 500]);
    expect(visibleRange(many(5), NEWEST, true)).toEqual([0, 5]);
    expect(visibleRange([], NEWEST, true)).toEqual([0, 0]);
  });

  it('is never longer than the limit, while reading old messages and at the end', () => {
    const items = many(1000);
    expect(visibleRange(items, { from: items[100]!.seq, to: null }, false)).toEqual([
      100,
      100 + MAX,
    ]);
    expect(visibleRange(items, { from: items[100]!.seq, to: null }, true)).toEqual([
      1000 - START,
      1000,
    ]);
  });

  it('keeps the first message while new ones arrive', () => {
    const items = many(100);
    const win = { from: items[20]!.seq, to: null };
    expect(visibleRange([...items, msg(999)], win, false)).toEqual([20, 101]);
  });
});

describe('moveWindow', () => {
  it('walks to the first message and back to the last without a gap', () => {
    const items = many(700);
    let range = visibleRange(items, NEWEST, true);
    for (let guard = 0; range[0] > 0; guard++) {
      expect(guard).toBeLessThan(100);
      const next = visibleRange(items, moveWindow(items, range, 'up')!, false);
      expect(next[0]).toBe(Math.max(0, range[0] - STEP));
      expect(next[1]).toBeGreaterThan(range[0]);
      expect(next[1] - next[0]).toBeLessThanOrEqual(MAX);
      range = next;
    }
    expect(moveWindow(items, range, 'up')).toBeNull();
    for (let guard = 0; range[1] < 700; guard++) {
      expect(guard).toBeLessThan(100);
      const next = visibleRange(items, moveWindow(items, range, 'down')!, false);
      expect(next[0]).toBeLessThan(range[1]);
      expect(next[1]).toBeGreaterThan(range[1]);
      range = next;
    }
    expect(moveWindow(items, range, 'down')).toBeNull();
  });
});

describe('buildRows', () => {
  it('groups the same person within five minutes, not across people or days', () => {
    const rows = draw([
      msg(1),
      msg(2),
      msg(3, { author: { userId: 'b', displayName: 'B' } }),
      msg(4, {
        author: { userId: 'b', displayName: 'B' },
        createdAt: new Date(T0 + 6 * 60_000).toISOString(),
      }),
      msg(5, { createdAt: new Date(T0 + 86_400_000).toISOString() }),
    ]);
    expect(rows.map((r) => r.continued)).toEqual([false, true, false, false, false]);
    expect(rows.map((r) => r.newDay)).toEqual([true, false, false, false, true]);
  });

  it('marks the first unread message of somebody else, once', () => {
    const mine = { author: { userId: 'me', displayName: 'Me' } };
    const rows = draw([msg(1), msg(2, mine), msg(3), msg(4)], { newAfter: 1 });
    expect(rows.map((r) => r.firstNew)).toEqual([false, false, true, false]);
    expect(rows[2]!.continued).toBe(false);
  });

  it('marks nothing when the place where reading stopped is not loaded', () => {
    const items = [msg(10), msg(11)];
    expect(draw(items, { newAfter: 3, hasOlder: true }).some((r) => r.firstNew)).toBe(false);
    expect(draw(items, { newAfter: 3 })[0]!.firstNew).toBe(true);
  });

  it('hides a deleted message unless it was answered', () => {
    const gone = { deletedAt: 'x', body: null, text: null };
    const rows = draw([msg(1, gone), msg(2, { ...gone, replyCount: 1 }), msg(3)]);
    expect(rows.map((r) => r.message.seq)).toEqual([2, 3]);
  });
});

describe('text', () => {
  it('plain text becomes a document and comes back', () => {
    for (const text of ['hi', 'a\nb', 'a\n\nb', 'سطر\nline'])
      expect(docToText(textToDoc(text))).toBe(text);
    expect(docToText(textToDoc('a\r\nb'))).toBe('a\nb');
  });

  it('copies lists, mentions and paragraphs as lines', () => {
    const p = (...content: unknown[]) => ({ type: 'paragraph', content });
    const t = (text: string) => ({ type: 'text', text });
    const doc = {
      type: 'doc',
      content: [
        p(t('Hello '), { type: 'mention', attrs: { id: 'x', label: 'Mona' } }),
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [p(t('one'))] },
            { type: 'listItem', content: [p(t('two'))] },
          ],
        },
      ],
    } as unknown as RichDoc;
    expect(docToText(doc)).toBe('Hello @Mona\none\ntwo');
    expect(docToText(null)).toBe('');
  });
});

describe('tasks in a message', () => {
  const id = '0b8f8f52-52a8-4f0c-8f0e-1d2c3b4a5968';
  it('finds links to tasks of this site only, each once', () => {
    const body = textToDoc(
      `see https://plan.test/tasks/${id} and https://plan.test/tasks/${id}?x=1 not https://evil.test/tasks/${id.replace('0b', '1b')}`,
    );
    expect(taskIdsIn({ body, update: null }, 'plan.test')).toEqual([id]);
    expect(taskIdsIn({ body: null, update: null }, 'plan.test')).toEqual([]);
  });
  it('knows whom a message mentions', () => {
    const body = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'u1', label: 'Sara' } }] },
      ],
    } as unknown as RichDoc;
    expect(mentionedIn(body)).toEqual(['u1']);
    expect(mentionedIn(null)).toEqual([]);
  });
  it('an update stands alone and does not mark the conversation as new', () => {
    const update = { type: 'project_status', status: 'active' } as const;
    const rows = draw([msg(1), msg(2, { update }), msg(3)], { newAfter: 1 });
    expect(rows.map((r) => r.continued)).toEqual([false, false, false]);
    expect(draw([msg(1), msg(2, { update })], { newAfter: 1 }).some((r) => r.firstNew)).toBe(false);
  });
});

describe('foundIn', () => {
  const hits = (text: string, q: string) =>
    foundIn(text, q)
      .filter((p) => p.hit)
      .map((p) => p.text);
  it('marks beginnings of words, in both languages, without changing the text', () => {
    expect(hits('Budget and budgets, not debudget', 'bud')).toEqual(['Bud', 'bud']);
    expect(hits('ميزانية المشروع', 'ميزان')).toEqual(['ميزان']);
    expect(hits('اجتماع الإدارة', 'الاداره')).toEqual(['الإدارة']);
    expect(hits('المِيزانيـة', 'الميزانيه')).toEqual(['المِيزانيـة']);
    expect(
      foundIn('a.b (c)', 'b c')
        .map((p) => p.text)
        .join(''),
    ).toBe('a.b (c)');
  });
  it('shows the place of the hit in a long message', () => {
    const parts = foundIn(`${'word '.repeat(200)}needle`, 'needle');
    expect(parts[0]!.text).toBe('…');
    expect(parts.at(-1)).toEqual({ text: 'needle', hit: true });
  });
  it('is safe with signs that mean something in a pattern', () => {
    expect(hits('what?', '?+*(')).toEqual([]);
  });
});
