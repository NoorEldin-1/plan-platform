import { describe, expect, it } from 'vitest';
import { AI_INDEX_EVENTS, createAiIndexHandler } from './index-queue.js';

describe('ai-index handler (unit)', () => {
  it('handles exactly the events that change retrievable text', () => {
    const handler = createAiIndexHandler({
      db: {} as never,
      flags: { resolve: async () => ({}) as never, isEnabled: async () => true },
    });
    expect([...handler.eventTypes].sort()).toEqual(Object.keys(AI_INDEX_EVENTS).sort());
    expect(new Set(Object.values(AI_INDEX_EVENTS))).toEqual(
      new Set(['knowledge_document', 'task', 'project']),
    );
  });
});
