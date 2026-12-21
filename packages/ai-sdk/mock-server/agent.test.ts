import { describe, expect, it } from 'vitest';
import { mockAgentDirectives, mockChatResponse } from './mock-llm.js';

const tools = [
  {
    function: {
      name: 'find_tools',
      parameters: { type: 'object', properties: { query: { type: 'string' } } },
    },
  },
  {
    function: {
      name: 'call_tool',
      parameters: { type: 'object', properties: { name: { type: 'string' } } },
    },
  },
  {
    function: {
      name: 'get_task',
      parameters: { type: 'object', properties: { id: { type: 'string' } } },
    },
  },
];

describe('mock LLM agent mode', () => {
  it('parses #tool directives line by line', () => {
    expect(
      mockAgentDirectives(
        'please\n#tool get_task {"id":"x"}\n#tool create_task {"title":"T"}\n#tool bad {oops}',
      ),
    ).toEqual([
      { name: 'get_task', args: { id: 'x' } },
      { name: 'create_task', args: { title: 'T' } },
      { name: 'bad', args: {} },
    ]);
  });

  it('calls an inlined tool directly and an unlisted one through call_tool, one per step', () => {
    const user = {
      role: 'user',
      content: '#tool get_task {"id":"x"}\n#tool create_task {"title":"T"}',
    };
    const first = mockChatResponse({ messages: [user], tools }, 'ok').choices[0]!.message;
    expect(first.tool_calls?.[0]?.function).toEqual({ name: 'get_task', arguments: '{"id":"x"}' });
    const second = mockChatResponse(
      {
        messages: [
          user,
          { role: 'assistant', content: null },
          { role: 'tool', content: '{"id":"x"}' },
        ],
        tools,
      },
      'ok',
    ).choices[0]!.message;
    expect(second.tool_calls?.[0]?.function).toEqual({
      name: 'call_tool',
      arguments: JSON.stringify({ name: 'create_task', args: { title: 'T' } }),
    });
    const third = mockChatResponse(
      {
        messages: [
          user,
          { role: 'assistant', content: null },
          { role: 'tool', content: '{"id":"x"}' },
          { role: 'assistant', content: null },
          { role: 'tool', content: 'pending confirmation' },
        ],
        tools,
      },
      'ok',
    ).choices[0]!.message;
    expect(third.tool_calls).toBeUndefined();
    expect(third.content).toBe('[mock:mock-chat] pending confirmation');
  });

  it('answers plain text without directives (no structured tool call in agent mode)', () => {
    const msg = mockChatResponse({ messages: [{ role: 'user', content: 'hello' }], tools }, 'ok')
      .choices[0]!.message;
    expect(msg.content).toBe('[mock:mock-chat] hello');
    expect(msg.tool_calls).toBeUndefined();
  });
});
