'use server';

import type {
  AssistantConversation,
  AssistantDecision,
  AssistantDetail,
  AssistantLocale,
} from '../../lib/api/assistant';
import { getAssistantApi } from '../../lib/api/assistant.server';
import { toActionResult, type ActionResult } from '../../lib/api/org';

/** Server actions of the assistant sheet: they run with the session's token; the API re-checks everything. */
export async function listConversationsAction(): Promise<ActionResult<AssistantConversation[]>> {
  return toActionResult(async () => (await getAssistantApi()).list());
}

export async function createConversationAction(): Promise<ActionResult<AssistantConversation>> {
  return toActionResult(async () => (await getAssistantApi()).create());
}

export async function getConversationAction(id: string): Promise<ActionResult<AssistantDetail>> {
  return toActionResult(async () => (await getAssistantApi()).get(id));
}

export async function confirmActionAction(
  id: string,
  locale: AssistantLocale,
): Promise<ActionResult<AssistantDecision>> {
  return toActionResult(async () => (await getAssistantApi()).confirm(id, locale));
}

export async function rejectActionAction(
  id: string,
  locale: AssistantLocale,
): Promise<ActionResult<AssistantDecision>> {
  return toActionResult(async () => (await getAssistantApi()).reject(id, locale));
}
