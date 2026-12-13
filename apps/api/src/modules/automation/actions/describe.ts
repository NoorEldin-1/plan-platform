import { z } from 'zod';
import type { AutomationAction } from './types.js';

export interface ActionDescription {
  key: string;
  requiredPermission: string;
  /** The action input as JSON Schema (input side, so defaults and coercions read as the author types them). */
  inputSchema: Record<string, unknown>;
}

/** What the builder UI (task 4.2) is told about one action; its side-panel form is generated from `inputSchema`. */
export function describeAction(action: AutomationAction<unknown>): ActionDescription {
  return {
    key: action.key,
    requiredPermission: action.requiredPermission,
    inputSchema: z.toJSONSchema(action.inputSchema, {
      io: 'input',
      unrepresentable: 'any',
    }) as Record<string, unknown>,
  };
}
