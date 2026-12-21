import type { Type } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { z } from 'zod';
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
export function splitArgs<S extends z.ZodTypeAny | undefined>(
  args: Record<string, unknown>,
  paramKeys: readonly string[],
  schema?: S,
): { params: Record<string, string>; rest: S extends z.ZodTypeAny ? z.output<S> : undefined } {
  const params: Record<string, string> = {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (paramKeys.includes(k)) params[k] = String(v).toLowerCase();
    else if (v !== undefined) rest[k] = v;
  }
  return { params, rest: (schema ? schema.parse(rest) : undefined) as never };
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
