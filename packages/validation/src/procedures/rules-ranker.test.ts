import { describe, expect, it } from 'vitest';
import { BUILTIN_PROCEDURES } from './builtins.js';
import { rankTemplates } from './rules-ranker.js';

const templates = Object.entries(BUILTIN_PROCEDURES).map(([code, t]) => ({
  code,
  definition: t.definition,
}));

describe('rankTemplates', () => {
  it('ranks the PDF example brief T1, T4, T2', () => {
    const r = rankTemplates(
      'An agent that classifies support tickets and drafts replies, connecting Zendesk and our CRM, small admin page',
      templates,
    );
    expect(r.ranking.map((x) => x.code)).toEqual(['T1', 'T4', 'T2']);
    expect(r.ranking[0]!.score).toBeGreaterThanOrEqual(60);
    expect(r.ranking[0]!.reasons[0]).toMatch(/^Brief mentions: agent, classif/);
    expect(r.noStrongFit).toBe(false);
    expect(r.hybrid).toBeUndefined();
  });
  it('matches Arabic keywords', () => {
    const r = rankTemplates('نريد تطبيق موبايل للعملاء على أندرويد', templates);
    expect(r.ranking[0]!.code).toBe('T3');
  });
  it('writes the reasons in the requested language', () => {
    const r = rankTemplates('نريد تطبيق موبايل للعملاء على أندرويد', templates, 'ar');
    expect(r.ranking[0]!.reasons[0]).toMatch(/^الموجز يذكر: /);
    expect(r.ranking[0]!.reasons[0]).not.toMatch(/Brief/);
  });
  it('flags no strong fit and suggests a hybrid', () => {
    const r = rankTemplates('A small page with some data for the team to review weekly', templates);
    expect(r.noStrongFit).toBe(true);
    expect(r.hybrid).toEqual([r.ranking[0]!.code, r.ranking[1]!.code]);
  });
  it('is deterministic', () => {
    const b = 'A mobile app with a website and an AI agent';
    expect(rankTemplates(b, templates)).toEqual(rankTemplates(b, templates));
  });
});
