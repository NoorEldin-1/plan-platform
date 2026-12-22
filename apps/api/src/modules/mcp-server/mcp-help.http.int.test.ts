import 'reflect-metadata';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withSystem } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';

// M3b: Plane explains itself over MCP: initialize instructions, prompts, guide resources and the help tools, through
// the official SDK client.

let h: OrgAccessHarness;
let base: string;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  base = (await h.app.getUrl()).replace('[::1]', '127.0.0.1');
  await withSystem(
    (tx) =>
      tx.tenantFeatureFlag.create({
        data: { organizationId: h.fx.orgA.id, key: 'mcp.server', enabled: true },
      }),
    { db: h.systemDb, context: { orgId: h.fx.orgA.id } },
  );
  h.app.get(FeatureFlagsService).invalidate();
});
afterAll(async () => {
  if (h)
    await withSystem((tx) => tx.tenantFeatureFlag.deleteMany({}), {
      db: h.systemDb,
      context: { orgId: h.fx.orgA.id },
    });
  await h?.close();
});

type User = { sub: string; email: string };
async function connect(user: User): Promise<Client> {
  const token = await h.issuer.mint({ sub: user.sub, email: user.email });
  const client = new Client({ name: 'plan-int-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/api/v1/mcp/${h.fx.orgA.id}`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(client: Client, name: string, args: Record<string, unknown>): Promise<any> {
  const r = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  expect(r.isError ?? false, r.content[0]?.text).toBe(false);
  return JSON.parse(r.content[0]!.text);
}

describe('Plane explains itself over MCP', () => {
  it('sends instructions and declares prompts and resources', async () => {
    const client = await connect(h.fx.orgA.users.owner);
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain('S1..S12');
    expect(instructions).toContain('search_help');
    expect(client.getServerCapabilities()).toMatchObject({ prompts: {}, resources: {}, tools: {} });
    await client.close();
  });

  it('lists the prompts and returns a recipe naming the tools', async () => {
    const client = await connect(h.fx.orgA.users.owner);
    const names = (await client.listPrompts()).prompts.map((p) => p.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'start_project_from_template',
        'run_procedure_stage',
        'submit_for_approval',
        'log_my_week',
        'weekly_status_report',
        'full_project_report',
        'build_automation',
      ]),
    );
    const got = await client.getPrompt({ name: 'log_my_week', arguments: {} });
    const text = (got.messages[0]!.content as { text: string }).text;
    expect(text).toContain('log_time');
    expect(text).toContain('submit_timesheet');
    await expect(
      client.getPrompt({ name: 'start_project_from_template', arguments: {} }),
    ).rejects.toThrow(/title/);
    await client.close();
  });

  it('lists and reads the guide resources in English and Arabic', async () => {
    const client = await connect(h.fx.orgA.users.owner);
    const uris = (await client.listResources()).resources.map((r) => r.uri);
    expect(uris).toContain('plan://guide/tasks');
    const en = await client.readResource({ uri: 'plan://guide/pages' });
    expect((en.contents[0] as { text: string }).text).toContain('# Every page, explained');
    const ar = await client.readResource({ uri: 'plan://guide/pages?lang=ar' });
    expect((ar.contents[0] as { text: string }).text).toContain('# شرح كل صفحة');
    await expect(client.readResource({ uri: 'plan://guide/nope' })).rejects.toThrow();
    await client.close();
  });

  it('search_help finds the right topic in English and Arabic; get_help_topic returns it', async () => {
    const client = await connect(h.fx.orgA.users.employee);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['search_help', 'get_help_topic', 'explain_page', 'my_permissions']),
    );
    const en = await call(client, 'search_help', { query: 'Approvals', lang: 'en' });
    expect(en.results.map((r: { id: string }) => r.id).slice(0, 3)).toContain('page/approvals');
    const ar = await call(client, 'search_help', { query: 'الموافقات' });
    expect(ar.results.map((r: { id: string }) => r.id).slice(0, 3)).toContain('page/approvals');
    const topic = await call(client, 'get_help_topic', { id: 'page/approvals', lang: 'ar' });
    expect(topic.markdown).toContain('الموافقات');
    expect(topic.url).toMatch(/\/approvals\/inbox$/);
    // MCP-1: help results are labelled as the Plane guide, with the section and a /guide link.
    expect(en.source).toBe('plan-guide');
    expect(en.results[0]).toMatchObject({ source: 'plan-guide' });
    expect(en.results[0].guideUrl).toMatch(/\/guide#[a-z0-9-]+$/);
    expect(topic).toMatchObject({ source: 'plan-guide' });
    expect(topic.guideUrl).toContain(`/guide#${topic.sectionId}`);
    // ...while `search` labels the organization's own data.
    expect(client.getInstructions()).toContain('plan-guide');
    await client.close();
    const owner = await connect(h.fx.orgA.users.owner);
    const data = await call(owner, 'search', { q: 'zzz-no-such-thing', semantic: '0' });
    expect(data.source).toBe('plan-data');
    await owner.close();
  });

  it('explain_page names the project screen for /projects/<uuid>', async () => {
    const client = await connect(h.fx.orgA.users.owner);
    const id = '3f2b9c1e-8a7d-4e6f-9b0a-1c2d3e4f5a6b';
    const r = await call(client, 'explain_page', {
      url: `https://plan.example.com/projects/${id}`,
    });
    expect(r).toMatchObject({
      found: true,
      screen: 'Project',
      pattern: '/projects/:id',
      ids: { id },
    });
    expect(r.tools).toContain('get_project');
    await client.close();
  });

  it('my_permissions differs between the owner and an employee', async () => {
    const owner = await connect(h.fx.orgA.users.owner);
    const employee = await connect(h.fx.orgA.users.employee);
    const o = await call(owner, 'my_permissions', {});
    const e = await call(employee, 'my_permissions', {});
    const count = (g: Record<string, string[]>): number => Object.values(g).flat().length;
    expect(o.roles.length).toBeGreaterThan(0);
    expect(count(o.can)).toBeGreaterThan(count(e.can));
    expect(o.can.Organization).toBeDefined();
    expect(e.cannot.Organization).toBeDefined();
    await owner.close();
    await employee.close();
  });
});
