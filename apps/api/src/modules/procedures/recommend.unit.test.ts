import { describe, expect, it } from 'vitest';
import { parseAiRanking } from './recommend.service.js';

const known = new Set(['T1', 'T2', 'T3', 'T4', 'MASTER']);

describe('parseAiRanking', () => {
  it('reads a fenced JSON answer, keeps known codes once and only allowed tailoring', () => {
    const out = parseAiRanking(
      '```json\n{"ranking":[{"code":"T1","score":81.6,"reasons":[" An agent "],"tailoring":["merge:S4->S3","drop:S8"]},{"code":"T1","score":10},{"code":"X9","score":99}]}\n```',
      known,
    );
    expect(out).toEqual([
      { code: 'T1', score: 82, reasons: ['An agent'], tailoring: ['merge:S4->S3'] },
    ]);
  });

  it('returns null for prose, broken JSON, a wrong shape or only unknown codes', () => {
    expect(parseAiRanking(null, known)).toBeNull();
    expect(parseAiRanking('T1 is best', known)).toBeNull();
    expect(parseAiRanking('{"ranking":[', known)).toBeNull();
    expect(parseAiRanking('{"ranking":[{"code":"T1","score":"high"}]}', known)).toBeNull();
    expect(parseAiRanking('{"ranking":[{"code":"ZZ","score":50}]}', known)).toBeNull();
  });
});
