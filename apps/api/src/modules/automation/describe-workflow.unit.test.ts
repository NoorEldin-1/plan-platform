import { describe, expect, it } from 'vitest';
import {
  buildAliases,
  describeSystemPrompt,
  describeWorkflowBody,
  resolveAliases,
  unnamedRefs,
  utcOffset,
} from './describe-workflow.js';

const refs = {
  me: 'id-me',
  projects: [{ id: 'id-p', name: 'Clinic' }],
  members: [{ id: 'id-m', name: 'Sara' }],
  destinations: [],
};

describe('describe a workflow', () => {
  it('turns short names into ids only where an id belongs', () => {
    const { ids, listing } = buildAliases(refs);
    expect(listing.projects).toEqual(['P1 = Clinic']);
    expect(
      resolveAliases(
        {
          conditions: [
            { path: 'payload.projectId', op: 'eq', value: 'P1' },
            { path: 'payload.code', op: 'eq', value: 'P1' },
          ],
          actions: [
            {
              key: 'notification.send',
              input: { title: 'P1', recipientMembershipIds: ['M1', 'ME', 'M9'] },
            },
          ],
        },
        ids,
      ),
    ).toEqual({
      conditions: [
        { path: 'payload.projectId', op: 'eq', value: 'id-p' },
        { path: 'payload.code', op: 'eq', value: 'P1' },
      ],
      actions: [
        {
          key: 'notification.send',
          input: { title: 'P1', recipientMembershipIds: ['id-m', 'id-me', 'M9'] },
        },
      ],
    });
  });
  it('knows the offset of a zone and refuses an unknown one', () => {
    const winter = new Date('2026-01-10T00:00:00Z');
    expect(utcOffset('Africa/Cairo', winter)).toBe('+02:00');
    expect(utcOffset('UTC', winter)).toBe('+00:00');
    const text = 'Tell me when a task is done';
    expect(
      describeWorkflowBody.safeParse({ description: text, timezone: 'Mars/One' }).success,
    ).toBe(false);
    expect(describeWorkflowBody.parse({ description: text }).timezone).toBe('UTC');
  });
  it('asks for the texts in the language of the person', () => {
    const prompt = (locale: 'en' | 'ar', description: string) =>
      describeSystemPrompt([], { locale, description, timezone: 'Africa/Cairo' }, new Date(0));
    expect(prompt('ar', 'x')).toContain('in Arabic');
    expect(prompt('en', 'لما تاسك تخلص ابعتلي')).toContain('in Arabic');
    expect(prompt('en', 'When a task is done')).toContain('in English');
    expect(prompt('en', 'x')).toContain('task.completed');
  });
  it('doubts a project or person the description does not name', () => {
    const { listing } = buildAliases(refs);
    const definition = {
      conditions: [{ path: 'payload.projectId', op: 'eq', value: 'P1' }],
      actions: [{ key: 'notification.send', input: { recipientMembershipIds: ['M1', 'ME'] } }],
    };
    const doubts = (text: string) => unnamedRefs(definition, listing, text).map((d) => d.path);
    expect(doubts('When a task is done in any project, tell me')).toEqual(['P1', 'M1']);
    expect(doubts('When a task of the clinic is done, tell Sara')).toEqual([]);
  });
});
