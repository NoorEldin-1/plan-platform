import { describe, expect, it } from 'vitest';
import {
  buildAliases,
  describeSystemPrompt,
  describeWorkflowBody,
  fixRecipients,
  lateNote,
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
  it('sends to the owner and the assignees through their own fields', () => {
    const send = (recipientMembershipIds: string[]) => ({
      actions: [{ key: 'notification.send', input: { title: 'x', recipientMembershipIds } }],
    });
    expect(
      fixRecipients(send(['{{ trigger.payload.projectId }}', '{{trigger.payload.taskId}}'])),
    ).toEqual({
      actions: [
        {
          key: 'notification.send',
          input: {
            title: 'x',
            ownerOfProjectId: '{{trigger.payload.projectId}}',
            assigneesOfTaskId: '{{trigger.payload.taskId}}',
          },
        },
      ],
    });
    expect(fixRecipients(send(['id-m']))).toEqual(send(['id-m']));
    // A field the event does not have: the assignees when it says so, otherwise nobody.
    expect(
      fixRecipients(send(['id-m', '{{trigger.payload.assigneeMembershipIds}}', '{{trigger.x}}'])),
    ).toEqual({
      actions: [
        {
          key: 'notification.send',
          input: {
            title: 'x',
            recipientMembershipIds: ['id-m'],
            assigneesOfTaskId: '{{trigger.payload.taskId}}',
          },
        },
      ],
    });
  });
  it('names a task by its code and keeps a scheduled reminder free of a task', () => {
    const action = (input: Record<string, unknown>) => [{ key: 'notification.send', input }];
    expect(
      fixRecipients({
        trigger: { type: 'event', event: 'task.completed' },
        actions: action({ title: 'Done: {{ trigger.payload.taskId }}', ownerOfProjectId: 'p' }),
      }).actions,
    ).toEqual(action({ title: 'Done: {{trigger.payload.code}}', ownerOfProjectId: 'p' }));
    expect(
      fixRecipients({
        trigger: { type: 'schedule', cron: '0 7 * * 1-5' },
        actions: action({
          title: 'Late',
          link: '/tasks/{{trigger.payload.taskId}}',
          assigneesOfTaskId: '{{trigger.payload.taskId}}',
          recipientMembershipIds: ['id-me'],
        }),
      }).actions,
    ).toEqual(action({ title: 'Late', link: '/me/tasks', recipientMembershipIds: ['id-me'] }));
  });
  it('says what it really does when asked about a task becoming late', () => {
    const d = { trigger: { type: 'schedule' }, actions: [{ key: 'notification.send' }] };
    expect(lateNote('When a task becomes overdue, tell its assignee', d, 'en')?.question).toContain(
      'cannot start',
    );
    expect(lateNote('لما مهمة تتأخر ابعت للمسؤول', d, 'en')?.question).toMatch(/لا يمكن/);
    expect(lateNote('Every Monday remind me to review overdue tasks', d, 'en')).toBeNull();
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
