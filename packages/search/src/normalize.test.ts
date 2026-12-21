import { describe, expect, it } from 'vitest';
import { normalizeText, normalizedSql, searchTerms, stemToken, tokenize } from './normalize.js';
import { PostgresSearchAdapter } from './postgres.js';

describe('normalizeText', () => {
  it('folds alef forms, alef maqsura and ta marbuta', () => {
    expect(normalizeText('أإآٱ')).toBe('اااا');
    expect(normalizeText('مستشفى')).toBe('مستشفي');
    expect(normalizeText('الإجازة')).toBe('الاجازه');
  });

  it('removes diacritics and tatweel, lowercases English', () => {
    expect(normalizeText('مُدِيـــرٌ')).toBe('مدير');
    expect(normalizeText('Leave REQUESTS')).toBe('leave requests');
  });
});

describe('stemToken', () => {
  it('strips one Arabic prefix when at least three letters remain', () => {
    expect(stemToken('الاجازه')).toBe('اجازه');
    expect(stemToken('والمشروع')).toBe('مشروع');
    expect(stemToken('بالقسم')).toBe('قسم');
    expect(stemToken('للموظف')).toBe('موظف');
    expect(stemToken('وقت')).toBe('وقت'); // only two letters would remain
    expect(stemToken('الف')).toBe('الف');
  });

  it('strips plural / possessive suffixes, keeping a stem of three letters or more', () => {
    expect(stemToken('طلبات')).toBe('طلب');
    expect(stemToken('مهندسون')).toBe('مهندس');
    expect(stemToken('موظفين')).toBe('موظف');
    expect(stemToken('كتابها')).toBe('كتاب');
    expect(stemToken(normalizeText('الإدارية'))).toBe('ادار');
    expect(stemToken('بات')).toBe('بات');
  });

  it('strips simple English plurals only', () => {
    expect(stemToken('requests')).toBe('request');
    expect(stemToken('boxes')).toBe('box');
    expect(stemToken('companies')).toBe('company');
    expect(stemToken('status')).toBe('status');
    expect(stemToken('class')).toBe('class');
    expect(stemToken('bus')).toBe('bus');
  });
});

describe('searchTerms', () => {
  it('turns «طلبات الإجازة» into stems found in «صفحة طلب الإجازة للموظف»', () => {
    const terms = searchTerms('طلبات الإجازة');
    expect(terms).toEqual(['طلب', 'اجازه']);
    const doc = normalizeText('صفحة طلب الإجازة للموظف');
    for (const t of terms) expect(doc).toContain(t);
  });

  it('drops one-letter terms, duplicates and punctuation', () => {
    expect(searchTerms('a requests, request!')).toEqual(['request']);
    expect(tokenize('PRJ-12 «طلب»')).toEqual(['prj', '12', 'طلب']);
  });
});

describe('normalizedSql', () => {
  it('folds the same characters as normalizeText and never embeds a query value', () => {
    const sql = normalizedSql('d."title"');
    expect(sql).toContain('translate(lower(d."title")');
    expect(sql).toContain('أإآٱىة');
  });

  it('the Postgres adapter passes the stems as a parameter', async () => {
    const seen: unknown[][] = [];
    await new PostgresSearchAdapter(async (_sql, params) => {
      seen.push(params);
      return [];
    }).query({
      organizationId: '00000000-0000-4000-8000-000000000001',
      visibility: {
        membershipId: '00000000-0000-4000-8000-000000000002',
        read: 'all',
        manage: 'all',
      },
      q: 'طلبات الإجازة',
      limit: 5,
    });
    expect(seen[0]).toContainEqual(['طلب', 'اجازه']);
  });
});
