import { describe, expect, it } from 'vitest';
import { MockAiProvider } from '../src/mock.js';
import { mockArgsFor, mockChatResponse } from './mock-llm.js';

const schema = {
  type: 'object',
  properties: {
    summary: { type: 'string', maxLength: 30 },
    tasks: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 40 },
          level: { type: 'integer', minimum: 1, maximum: 5 },
          kind: { type: 'string', enum: ['a', 'b'] },
          done: { type: 'boolean' },
        },
      },
    },
  },
};

describe('mock structured tool answers', () => {
  it('synthesizes deterministic arguments that satisfy the schema', () => {
    const args = mockArgsFor(schema, 'Launch the site') as {
      summary: string;
      tasks: { title: string; level: number; kind: string; done: boolean }[];
    };
    expect(args.summary.length).toBeLessThanOrEqual(30);
    expect(args.tasks).toHaveLength(2);
    expect(args.tasks[0]).toEqual({
      title: 'title 1: Launch the site',
      level: 1,
      kind: 'a',
      done: false,
    });
    expect(args.tasks[1]!.title).toBe('title 2: Launch the site');
    expect(mockArgsFor(schema, 'Launch the site')).toEqual(args);
  });

  it('an ok answer calls the first typed tool; untyped tools keep the plain text answer', () => {
    const typed = mockChatResponse(
      {
        messages: [{ role: 'user', content: 'Plan it' }],
        tools: [{ function: { name: 'propose', parameters: schema } }],
      },
      'ok',
    );
    expect(typed.choices[0]!.message.tool_calls?.[0]?.function.name).toBe('propose');
    const untyped = mockChatResponse(
      {
        messages: [{ role: 'user', content: 'Plan it' }],
        tools: [{ function: { name: 't', parameters: { type: 'object' } } }],
      },
      'ok',
    );
    expect(untyped.choices[0]!.message.tool_calls).toBeUndefined();
    expect(untyped.choices[0]!.message.content).toContain('Plan it');
  });

  it('the in-process provider passes tool schemas through', async () => {
    const res = await new MockAiProvider().chat({
      model: 'mock-chat',
      messages: [{ role: 'user', content: 'Plan it' }],
      tools: [{ name: 'propose', parameters: schema }],
      maxTokens: 100,
      signal: new AbortController().signal,
    });
    expect(res.toolCalls[0]?.name).toBe('propose');
    expect((res.toolCalls[0]?.arguments as { tasks: unknown[] }).tasks).toHaveLength(2);
  });
});
