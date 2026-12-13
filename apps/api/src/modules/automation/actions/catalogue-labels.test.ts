import { readFileSync } from 'node:fs';
import { AUTOMATION_TRIGGER_EVENTS } from '@plan/validation';
import { describe, expect, it } from 'vitest';
import { buildActions, type ActionDeps } from './actions.js';
import { describeAction } from './describe.js';

/**
 * The builder UI (task 4.2) shows every action, its required permission, its input fields, their option values and
 * the trigger events in the user's language. This derives the list from the REAL action definitions, so a new action,
 * field or enum value without an English and an Arabic label fails here instead of leaking a raw key into the UI.
 */
type Tree = Record<string, unknown>;
const catalogue = (locale: 'en' | 'ar'): Tree =>
  (
    JSON.parse(
      readFileSync(new URL(`../../../../../web/messages/${locale}.json`, import.meta.url), 'utf8'),
    ) as { automation: Tree }
  ).automation;
const get = (tree: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], tree);
const safe = (key: string): string => key.replace(/\./g, '_');

function enumValues(schema: unknown, out: string[] = []): string[] {
  if (!schema || typeof schema !== 'object') return out;
  const s = schema as Tree;
  if (Array.isArray(s.enum)) out.push(...s.enum.map(String));
  for (const v of Object.values(s)) if (v && typeof v === 'object') enumValues(v, out);
  return out;
}

function requiredLabels(): string[] {
  const keys = new Set<string>();
  for (const action of buildActions({} as ActionDeps)) {
    const d = describeAction(action);
    keys.add(`actionNames.${safe(d.key)}`);
    keys.add(`permissions.${safe(d.requiredPermission)}`);
    const props = (d.inputSchema.properties ?? {}) as Tree;
    for (const name of Object.keys(props)) keys.add(`fields.${name}`);
    for (const v of enumValues(d.inputSchema)) keys.add(`values.${v}`);
  }
  for (const e of AUTOMATION_TRIGGER_EVENTS) keys.add(`events.${safe(e)}`);
  return [...keys].sort();
}

describe('builder labels for the action catalogue', () => {
  it('derives a non-trivial list from the action definitions', () => {
    const keys = requiredLabels();
    expect(keys).toContain('actionNames.task_create');
    expect(keys).toContain('values.urgent');
    expect(keys.length).toBeGreaterThan(40);
  });

  it.each(['en', 'ar'] as const)(
    '%s has a label for every action, permission, field, value and event',
    (locale) => {
      const messages = catalogue(locale);
      const missing = requiredLabels().filter((k) => typeof get(messages, k) !== 'string');
      expect(missing).toEqual([]);
    },
  );
});
