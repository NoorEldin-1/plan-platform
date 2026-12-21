import 'reflect-metadata';
import type { ModuleRef } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Actor } from '../organizations/actor.js';
import { TOOL_REGISTRY } from './registry.js';
import { parseToolArgs, setToolServices } from './tool-input.js';
import type { ToolContext } from './tool.types.js';

// Regression for ASSIST-5 (args validated twice; the second parse failed on already-transformed values): every
// registry tool is run with a generated valid argument sample against stub services. The run may fail for business
// reasons (the stubs return nothing), but it must never throw a ZodError: route bodies are parsed exactly once.

type Json = {
  type?: string | string[];
  properties?: Record<string, Json>;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Json[];
  oneOf?: Json[];
  items?: Json;
  minItems?: number;
  minimum?: number;
  minLength?: number;
  format?: string;
  pattern?: string;
  default?: unknown;
};

const UUID = '00000000-0000-4000-8000-0000000000aa';

function sample(s: Json, key = ''): unknown {
  if (s.const !== undefined) return s.const;
  if (s.enum?.length) return s.enum[0];
  if (s.default !== undefined) return s.default;
  const alt = s.anyOf ?? s.oneOf;
  if (alt?.length) return sample(alt.find((a) => a.type !== 'null') ?? alt[0]!, key);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  switch (type) {
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const k of s.required ?? []) out[k] = sample(s.properties?.[k] ?? {}, k);
      return out;
    }
    case 'array':
      return Array.from({ length: s.minItems ?? 0 }, () => sample(s.items ?? {}, key));
    case 'integer':
    case 'number':
      return Math.max(s.minimum ?? 1, 1);
    case 'boolean':
      return false;
    case 'string':
    default: {
      if (s.format === 'uuid' || /id$/i.test(key) || s.pattern?.includes('[0-9a-f]{8}'))
        return UUID;
      if (s.format === 'date' || /date$|^(from|to)$/i.test(key)) return '2026-12-01';
      if (s.format === 'date-time' || /At$/.test(key)) return '2026-12-01T10:00:00.000Z';
      if (s.format === 'email') return 'someone@example.com';
      if (s.format === 'uri' || /url$/i.test(key)) return 'https://example.com/x';
      return 'x'.repeat(Math.max(s.minLength ?? 1, 1));
    }
  }
}

// Every service method resolves to an empty value: the tool's own argument handling is what is under test.
const stubService = new Proxy(
  {},
  {
    get: (_t, prop) =>
      prop === 'then' ? undefined : (..._args: unknown[]) => Promise.resolve(undefined),
  },
);
setToolServices({ get: () => stubService } as unknown as ModuleRef);

const actor = {
  userId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
  membershipId: '00000000-0000-4000-8000-000000000003',
  principal: { userId: 'u', grants: [], permissions: [] },
} as unknown as Actor;

const ctx = { channel: 'mcp' } as unknown as ToolContext;

describe('registry arguments are parsed once', () => {
  const generated: string[] = [];
  const skipped: string[] = [];

  for (const def of TOOL_REGISTRY) {
    it(`${def.name}: a valid sample never fails a second validation`, async () => {
      const schema = z.toJSONSchema(def.input, { io: 'input', unrepresentable: 'any' }) as Json;
      const parsed = parseToolArgs(def.input, sample(schema));
      if (!parsed.success) {
        skipped.push(def.name); // the generator could not build a valid sample (refinements); reported below
        return;
      }
      generated.push(def.name);
      try {
        await def.run(actor, parsed.data, ctx);
      } catch (error) {
        expect(error, `${def.name} re-validated its arguments`).not.toBeInstanceOf(z.ZodError);
      }
    });
  }

  it('builds a valid sample for most tools', () => {
    console.info(
      `[agent-tools] args samples: ${generated.length} ok, skipped: ${skipped.join(', ')}`,
    );
    expect(generated.length).toBeGreaterThan(TOOL_REGISTRY.length * 0.8);
  });
});

describe('ASSIST-5', () => {
  it('list_my_approvals accepts includeDelegated as sent by a model', async () => {
    const def = TOOL_REGISTRY.find((t) => t.name === 'list_my_approvals')!;
    for (const raw of [{ limit: 25 }, { limit: 25, includeDelegated: 'false' }, {}]) {
      const parsed = parseToolArgs(def.input, raw);
      expect(parsed.success, JSON.stringify(raw)).toBe(true);
      const error = await Promise.resolve(def.run(actor, parsed.data, ctx)).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).not.toBeInstanceOf(z.ZodError);
    }
  });
});
