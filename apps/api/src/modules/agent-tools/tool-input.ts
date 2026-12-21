import type { Type } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { z } from 'zod';
import { ToolError } from './errors.js';
import type { ToolDef } from './tool.types.js';

/** A path parameter: a UUID (the controllers' `UuidPipe`), lower-cased by {@link splitArgs}. */
export const idParam = (description: string) =>
  z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'Must be a UUID')
    .describe(description);

type AnyObject = z.ZodObject<z.ZodRawShape>;

/**
 * One flat input object for a tool: the route's path parameters plus the fields of its body and/or query schema
 * (models handle flat arguments best). The flat object only shapes the arguments; `splitArgs` re-validates the
 * body/query part with the controller's ORIGINAL schema, so its refinements and `.strict()` still apply.
 */
export function routeInput<P extends z.ZodRawShape, B extends AnyObject | undefined = undefined>(
  params: P,
  part?: B,
): z.ZodObject<P & (B extends AnyObject ? B['shape'] : object)> {
  return z.object({ ...params, ...(part?.shape ?? {}) }) as never;
}

/** Splits flat tool arguments into the path parameters and the rest, parsed with the route's own schema. */
/**
 * The caller's raw arguments behind each validated argument object (filled by `parseToolArgs`). Arguments are
 * validated ONCE against the tool's flat input; route bodies are then parsed ONCE from the raw values with the route's
 * own schema in `splitArgs`. Re-parsing already-parsed output broke every schema with a transform (ASSIST-5: an enum
 * transform 'false' -> false, then the second parse rejected the boolean).
 */
const RAW_ARGS = new WeakMap<object, Record<string, unknown>>();

/** Validates raw tool arguments against the tool's input and remembers the raw values for `splitArgs`. */
export function parseToolArgs(
  input: z.ZodTypeAny,
  raw: unknown,
): ReturnType<z.ZodTypeAny['safeParse']> {
  const source = raw ?? {};
  const parsed = input.safeParse(source);
  if (
    parsed.success &&
    parsed.data &&
    typeof parsed.data === 'object' &&
    typeof source === 'object'
  )
    RAW_ARGS.set(parsed.data as object, source as Record<string, unknown>);
  return parsed;
}

export function splitArgs<S extends z.ZodTypeAny | undefined>(
  args: Record<string, unknown>,
  paramKeys: readonly string[],
  schema?: S,
): { params: Record<string, string>; rest: S extends z.ZodTypeAny ? z.output<S> : undefined } {
  const raw = RAW_ARGS.get(args);
  const params: Record<string, string> = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (paramKeys.includes(k)) params[k] = String(v).toLowerCase();
    else {
      // The raw value the caller sent, parsed once below by the route's schema (which applies its own defaults: a
      // default's OUTPUT, e.g. `true` of an 'true'|'false' enum, is not valid input). Without raw values (a direct
      // `run` call), the validated value is used.
      const value = raw ? raw[k] : v;
      if (value !== undefined) rest[k] = value;
    }
  }
  if (!schema) return { params, rest: undefined as never };
  const body = schema.safeParse(rest);
  // A route-level rule (e.g. "change at least one field") answers VALIDATION, as the controller answers 400.
  if (!body.success)
    throw new ToolError(
      'VALIDATION',
      body.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; '),
    );
  return { params, rest: body.data as never };
}

// --- services -------------------------------------------------------------------------------------------------------

let moduleRef: ModuleRef | undefined;

/** Called once by `ToolRunner` so tool definitions (plain objects) can reach the Nest services they call. */
export function setToolServices(ref: ModuleRef): void {
  moduleRef = ref;
}

/** The application's instance of a service (any module). Only valid inside `run`. */
export function svc<T>(token: Type<T> | symbol): T {
  if (!moduleRef) throw new Error('agent-tools: ToolRunner has not been initialised');
  return moduleRef.get<T>(token, { strict: false });
}

/** Identity helper with inference for one tool definition. */
export function tool<I extends z.ZodTypeAny>(def: ToolDef<I>): ToolDef {
  return def as unknown as ToolDef;
}
