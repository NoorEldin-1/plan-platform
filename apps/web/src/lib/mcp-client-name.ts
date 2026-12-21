/** Longest raw client name shown when it is not a known app. */
export const CLIENT_NAME_MAX = 40;

/** Known MCP client names (the `clientInfo.name` an app sends), matched case-insensitively, first match wins. */
const KNOWN: readonly [RegExp, string][] = [
  [/claude[\s_-]*code/i, 'Claude Code'],
  [/claude[\s_-]*desktop/i, 'Claude Desktop'],
  [/anthropic|claude[\s_.-]*ai|^claude$/i, 'Claude'],
  [/chatgpt|openai/i, 'ChatGPT'],
  [/cursor/i, 'Cursor'],
  [/visual[\s_-]*studio[\s_-]*code|vs[\s_-]*code/i, 'VS Code'],
  [/inspector/i, 'MCP Inspector'],
];

/**
 * Friendly name of an MCP client for display (audit "via" badge, recent MCP activity): known apps get their product
 * name ("Anthropic/ClaudeAI" -> "Claude"); anything else is the raw name, trimmed to {@link CLIENT_NAME_MAX} chars.
 * The raw name stays unchanged in the database. Returns null for an empty name.
 */
export function friendlyClientName(raw: string | null | undefined): string | null {
  const name = raw?.trim() ?? '';
  if (!name) return null;
  for (const [re, friendly] of KNOWN) if (re.test(name)) return friendly;
  return name.length > CLIENT_NAME_MAX ? `${name.slice(0, CLIENT_NAME_MAX - 1)}…` : name;
}
