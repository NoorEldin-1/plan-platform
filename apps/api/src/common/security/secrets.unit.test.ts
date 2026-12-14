import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { InternalServerErrorException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { toErrorResponse } from '../error.filter.js';

/**
 * Task 4.8a secrets audit. Logs, error bodies and audit rows must not carry credentials. These checks keep the
 * audit from regressing; the review itself is written up in docs/security.md, "Secrets in logs, errors and audit".
 */
const SECRET_WORDS =
  /(access_?token|refresh_?token|id_?token|client_?secret|password|api_?key|private_?key|authorization|cookie|blob|ciphertext|plaintext)/i;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === 'dist' || name === 'node_modules' ? [] : sources(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

/** Every logger / console call in API and worker sources, with the argument text up to the closing paren. */
function logCalls(): { file: string; call: string }[] {
  const roots = [
    join(__dirname, '..', '..'),
    join(__dirname, '..', '..', '..', '..', 'worker', 'src'),
  ];
  const out: { file: string; call: string }[] = [];
  for (const file of roots.flatMap(sources)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(
      /\b(?:logger|log|console)\.(?:trace|debug|info|log|warn|error|fatal)\(/g,
    )) {
      let depth = 0;
      let end = m.index + m[0].length - 1;
      for (; end < text.length; end++) {
        if (text[end] === '(') depth++;
        else if (text[end] === ')' && --depth === 0) break;
      }
      out.push({ file, call: text.slice(m.index, end + 1) });
    }
  }
  return out;
}

describe('secrets audit', () => {
  it('finds the log call sites it audits', () => {
    expect(logCalls().length).toBeGreaterThan(20);
  });

  it('no log call references a credential-bearing value', () => {
    const offenders = logCalls()
      .filter(({ call }) => SECRET_WORDS.test(call))
      .map(({ file, call }) => `${file}: ${call.slice(0, 160)}`);
    expect(offenders).toEqual([]);
  });

  it('500 bodies never echo the underlying message (connection strings, tokens)', () => {
    const leak = 'postgres://plan:hunter2@db/plan token=eyJhbGciOi';
    for (const exception of [new Error(leak), new InternalServerErrorException(leak)]) {
      const { body } = toErrorResponse(exception, 'c1');
      expect(JSON.stringify(body)).not.toContain('hunter2');
      expect(JSON.stringify(body)).not.toContain('eyJ');
    }
  });
});
