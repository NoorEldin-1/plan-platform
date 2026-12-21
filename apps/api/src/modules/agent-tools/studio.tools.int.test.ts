import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit } from '../sprints/planning.test-support.js';
import { ToolRunner } from './tool-runner.js';
import type { ToolResult } from './tool.types.js';

// M3 PR C: the Studio (brands, campaigns, content, publishing, social accounts), AI and client-access tools run the
// real services with the user's own Actor, and the route's permission gate refuses members without it.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
type Role = keyof OrgAccessHarness['fx']['orgA']['users'];
const call = async (role: Role, name: string, args: Record<string, unknown> = {}) =>
  h.app.get(ToolRunner).run(await h.actor(h.fx.orgA.id, h.fx.orgA.users[role]), name, args, {
    channel: 'mcp',
    clientName: 'test',
  });
const data = <T>(res: ToolResult): T => {
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return (res as { data: T }).data;
};
const forbidden = (res: ToolResult) => expect(res).toMatchObject({ ok: false, code: 'FORBIDDEN' });
const uuid = () => crypto.randomUUID();
let seq = 0;
const mkBrand = async (): Promise<{ id: string }> =>
  data(
    await call('marketing_manager', 'create_brand', {
      name: `Tool brand ${Date.now()}-${++seq}`,
      timezone: 'Africa/Cairo',
    }),
  );

describe('brands tools', () => {
  it('create_brand and get_brand work for a marketing manager', async () => {
    const brand = await mkBrand();
    const got = data<{ id: string }>(
      await call('marketing_manager', 'get_brand', { id: brand.id }),
    );
    expect(got.id).toBe(brand.id);
  });
  it('an employee cannot create a brand', async () => {
    forbidden(await call('employee', 'create_brand', { name: 'Nope', timezone: 'UTC' }));
  });
});

describe('campaigns tools', () => {
  it('create_campaign then list_campaigns shows it', async () => {
    const brand = await mkBrand();
    const c = data<{ id: string }>(
      await call('marketing_manager', 'create_campaign', {
        brandId: brand.id,
        name: 'Launch',
        startDate: '2027-01-01',
        endDate: '2027-01-31',
      }),
    );
    const list = data<{ items: { id: string }[] }>(
      await call('marketing_manager', 'list_campaigns', { brandId: brand.id }),
    );
    expect(list.items.map((i) => i.id)).toContain(c.id);
  });
  it('an employee cannot list campaigns', async () => {
    forbidden(await call('employee', 'list_campaigns'));
  });
});

describe('content tools', () => {
  it('create_content_idea, then convert it to a draft post and list posts by id', async () => {
    const brand = await mkBrand();
    const idea = data<{ id: string }>(
      await call('marketing_manager', 'create_content_idea', {
        brandId: brand.id,
        title: 'Spring post',
      }),
    );
    const post = data<{ id: string }>(
      await call('marketing_manager', 'convert_content_idea', { id: idea.id }),
    );
    const list = data<{ items: { id: string }[] }>(
      await call('marketing_manager', 'list_posts', { ids: post.id }),
    );
    expect(list.items.map((i) => i.id)).toEqual([post.id]);
  });
  it('an employee cannot create a content idea', async () => {
    forbidden(await call('employee', 'create_content_idea', { brandId: uuid(), title: 'Nope' }));
  });
});

describe('publishing tools', () => {
  it('list_publishing_jobs works for a publisher (attention filter as a string)', async () => {
    const res = data<{ items: unknown[] }>(
      await call('publisher', 'list_publishing_jobs', { attention: 'true' }),
    );
    expect(Array.isArray(res.items)).toBe(true);
  });
  it('a marketing manager without social.publish cannot retry a job', async () => {
    forbidden(
      await call('marketing_manager', 'retry_publishing_job', { id: uuid(), expectedVersion: 1 }),
    );
  });
});

describe('social-accounts tools', () => {
  it('list_social_providers and list_social_accounts work for a marketing manager', async () => {
    const providers = data<{ items: unknown[] }>(
      await call('marketing_manager', 'list_social_providers'),
    );
    expect(providers.items.length).toBeGreaterThan(0);
    data(await call('marketing_manager', 'list_social_accounts'));
  });
  it('an employee cannot disconnect a social account', async () => {
    forbidden(await call('employee', 'disconnect_social_account', { id: uuid() }));
  });
});

describe('ai tools', () => {
  it('list_ai_proposals works for an employee', async () => {
    expect(Array.isArray(data(await call('employee', 'list_ai_proposals')))).toBe(true);
  });
  it('a publisher (no ai.use) cannot list AI proposals', async () => {
    forbidden(await call('publisher', 'list_ai_proposals'));
  });
});

describe('ai-gateway tools', () => {
  it('get_ai_policy and get_ai_usage work for the owner', async () => {
    data(await call('owner', 'get_ai_policy'));
    data(await call('owner', 'get_ai_usage', { limit: 5 }));
  });
  it('an employee cannot read the AI policy', async () => {
    forbidden(await call('employee', 'get_ai_policy'));
  });
});

describe('portal (client access) tools', () => {
  it('get_project_client_access works for the owner', async () => {
    const project = await k.mkProject();
    data(await call('owner', 'get_project_client_access', { projectId: project.id }));
  });
  it('an employee cannot manage client access', async () => {
    const project = await k.mkProject();
    forbidden(
      await call('employee', 'invite_project_client', {
        projectId: project.id,
        email: 'client@example.com',
      }),
    );
  });
});
