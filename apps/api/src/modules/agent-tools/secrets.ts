import type { ToolDef } from './tool.types.js';

/** What stands for a secret argument in anything that is shown or stored. */
export const HIDDEN = '[hidden]';

/** The arguments of a call as they may be shown or stored: secret ones are replaced. */
export function maskArgs(
  def: Pick<ToolDef, 'secretArgs'> | undefined,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const secret = def?.secretArgs?.filter((k) => args[k] !== undefined) ?? [];
  if (secret.length === 0) return args;
  return { ...args, ...Object.fromEntries(secret.map((k) => [k, HIDDEN])) };
}

const KEEP = ['id', 'code', 'number', 'status', 'version'];
/** Ids, short codes and states look like this; a sentence does not. */
const TOKEN = /^[\p{L}\p{N}._-]{1,64}$/u;

/** Ids, codes and states only: what the model needs to name the record, nothing a user wrote. */
export function resultOutline(data: unknown): Record<string, string | number | boolean> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const kept = Object.entries(data as Record<string, unknown>).filter(
    ([k, v]) =>
      KEEP.includes(k) &&
      (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && TOKEN.test(v))),
  );
  return Object.fromEntries(kept) as Record<string, string | number | boolean>;
}
