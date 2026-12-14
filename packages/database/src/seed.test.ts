import { describe, expect, it } from 'vitest';
import { SEED } from './seed-data.js';

describe('seed data', () => {
  it('matches the Keycloak demo users', () => {
    expect(SEED.users.map((u) => u.email).sort()).toEqual([
      'aiviewerb@orgb.test',
      'approvera@orga.test',
      'capacitya@orga.test',
      'journeya@orga.test',
      'leada@orga.test',
      'marketinga@orga.test',
      'membera@orga.test',
      'mx-client@orgm.test',
      'mx-creator@orgm.test',
      'mx-department-manager@orgm.test',
      'mx-employee@orgm.test',
      'mx-executive@orgm.test',
      'mx-marketing-manager@orgm.test',
      'mx-owner@orgm.test',
      'mx-project-manager@orgm.test',
      'mx-publisher@orgm.test',
      'mx-team-lead@orgm.test',
      'ownera@orga.test',
      'ownerb@orgb.test',
      'publishera@orga.test',
      'qaa@orga.test',
      'reviewera@orga.test',
      'studiocreatora@orga.test',
      'studioreadera@orga.test',
    ]);
  });

  it('keeps emails lowercase (DB check) and ids valid uuids', () => {
    for (const u of SEED.users) {
      expect(u.email).toBe(u.email.toLowerCase());
      expect(u.id).toMatch(/^[0-9a-f-]{36}$/);
    }
    for (const o of SEED.orgs) expect(o.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('defines three organisations (Org A, Org B, the matrix org) with disjoint ids', () => {
    expect(SEED.orgs).toHaveLength(3);
    expect(new Set(SEED.orgs.map((o) => o.id)).size).toBe(3);
  });

  it('only references catalogue permissions from default roles', () => {
    const catalog = new Set(SEED.permissions.map((p) => p.key));
    for (const r of SEED.defaultRoles)
      for (const p of r.permissions) expect(catalog.has(p)).toBe(true);
  });
});
