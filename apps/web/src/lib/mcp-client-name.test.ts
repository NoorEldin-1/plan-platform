import { describe, expect, it } from 'vitest';
import { CLIENT_NAME_MAX, friendlyClientName } from './mcp-client-name';

describe('friendlyClientName', () => {
  it('maps known MCP clients to product names', () => {
    expect(friendlyClientName('Anthropic/ClaudeAI')).toBe('Claude');
    expect(friendlyClientName('claude-ai')).toBe('Claude');
    expect(friendlyClientName('claude-code')).toBe('Claude Code');
    expect(friendlyClientName('Claude Desktop')).toBe('Claude Desktop');
    expect(friendlyClientName('openai-mcp')).toBe('ChatGPT');
    expect(friendlyClientName('ChatGPT')).toBe('ChatGPT');
    expect(friendlyClientName('cursor-vscode')).toBe('Cursor');
    expect(friendlyClientName('Visual Studio Code')).toBe('VS Code');
    expect(friendlyClientName('vscode')).toBe('VS Code');
    expect(friendlyClientName('mcp-inspector')).toBe('MCP Inspector');
  });

  it('falls back to the trimmed raw name, at most 40 characters', () => {
    expect(friendlyClientName('  my-agent  ')).toBe('my-agent');
    const long = friendlyClientName('x'.repeat(100))!;
    expect(long.length).toBe(CLIENT_NAME_MAX);
    expect(long.endsWith('…')).toBe(true);
  });

  it('returns null for no name', () => {
    expect(friendlyClientName(null)).toBeNull();
    expect(friendlyClientName('   ')).toBeNull();
  });
});
