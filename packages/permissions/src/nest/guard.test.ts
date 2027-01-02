import 'reflect-metadata';
import {
  Controller,
  ForbiddenException,
  Get,
  Module,
  NotFoundException,
  UnauthorizedException,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RequirePermission, SkipPermissionCheck, SupportReadable } from './decorators.js';
import { PermissionsGuard } from './guard.js';
import { PermissionsModule } from './module.js';
import { PERMISSION_REQUIREMENTS_KEY } from './tokens.js';
import type {
  PermissionDecisionEvent,
  PermissionRequirement,
  PermissionsModuleOptions,
  PrincipalResolver,
  ResourceResolver,
} from './types.js';
import type { Principal } from '../types.js';
import {
  CHAIN,
  ORG,
  PROJECT,
  USER,
  grantAt,
  principalWith,
  resourceAt,
} from '../testing.fixtures.js';

// Handlers are decorated through plain function calls so the tests do not depend on a
// particular decorator transform.
function makeController(
  decorate: (proto: object, name: string, descriptor: PropertyDescriptor) => void,
  classDecorators: ClassDecorator[] = [],
) {
  class Sample {
    handler(): string {
      return 'ok';
    }
  }
  const descriptor = Object.getOwnPropertyDescriptor(Sample.prototype, 'handler')!;
  decorate(Sample.prototype, 'handler', descriptor);
  for (const cd of classDecorators) cd(Sample);
  return { Sample, handler: Sample.prototype.handler };
}

function contextFor(
  Sample: new () => unknown,
  handler: () => unknown,
  request: unknown = {},
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => Sample,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const projectResolver: ResourceResolver = () => resourceAt(CHAIN);

function guardWith(
  principal: Principal | undefined,
  onDecision?: PermissionsModuleOptions['onDecision'],
) {
  const resolver: PrincipalResolver = { resolve: () => principal };
  return new PermissionsGuard(new Reflector(), {
    principalResolver: resolver,
    ...(onDecision ? { onDecision } : {}),
  });
}

describe('RequirePermission metadata', () => {
  it('records requirements on the handler and attaches the guard', () => {
    const { handler } = makeController((p, n, d) =>
      RequirePermission('task.read', projectResolver)(p, n, d),
    );
    const reqs = Reflect.getMetadata(
      PERMISSION_REQUIREMENTS_KEY,
      handler,
    ) as PermissionRequirement[];
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ permission: 'task.read' });
    expect(Reflect.getMetadata('__guards__', handler)).toContain(PermissionsGuard);
  });

  it('stacks instead of overwriting, and the resolver is optional', () => {
    const { handler } = makeController((p, n, d) => {
      RequirePermission('task.read')(p, n, d);
      RequirePermission('task.update', projectResolver)(p, n, d);
    });
    const reqs = Reflect.getMetadata(
      PERMISSION_REQUIREMENTS_KEY,
      handler,
    ) as PermissionRequirement[];
    expect(reqs.map((r) => r.permission)).toEqual(['task.read', 'task.update']);
    expect('resolver' in reqs[0]!).toBe(false);
  });

  it('supports class-level requirements', () => {
    const { Sample } = makeController(() => undefined, [RequirePermission('project.read')]);
    expect(Reflect.getMetadata(PERMISSION_REQUIREMENTS_KEY, Sample)).toHaveLength(1);
    expect(Reflect.getMetadata('__guards__', Sample)).toContain(PermissionsGuard);
  });
});

describe('PermissionsGuard', () => {
  const owner = principalWith([grantAt('owner', 'org')]);

  it('allows when the principal holds the permission on the resolved resource', async () => {
    const { Sample, handler } = makeController((p, n, d) =>
      RequirePermission('task.update', projectResolver)(p, n, d),
    );
    await expect(guardWith(owner).canActivate(contextFor(Sample, handler))).resolves.toBe(true);
  });

  it('answers 401 when no principal can be resolved', async () => {
    const { Sample, handler } = makeController((p, n, d) =>
      RequirePermission('task.read', projectResolver)(p, n, d),
    );
    await expect(
      guardWith(undefined).canActivate(contextFor(Sample, handler)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('answers 403 with a generic body that does not leak the reason', async () => {
    const { Sample, handler } = makeController((p, n, d) =>
      RequirePermission('role.manage', projectResolver)(p, n, d),
    );
    const employee = principalWith([grantAt('employee', 'project')]);
    const error = await guardWith(employee)
      .canActivate(contextFor(Sample, handler))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toEqual({
      code: 'FORBIDDEN',
      message: 'Access denied',
    });
  });

  it('denies suspended members', async () => {
    const { Sample, handler } = makeController((p, n, d) =>
      RequirePermission('task.read', projectResolver)(p, n, d),
    );
    const suspended = { ...owner, status: 'suspended' as const };
    await expect(
      guardWith(suspended).canActivate(contextFor(Sample, handler)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('without a resolver checks the organization level, so narrower grants do not satisfy it', async () => {
    const { Sample, handler } = makeController((p, n, d) =>
      RequirePermission('project.read')(p, n, d),
    );
    const projectOnly = principalWith([grantAt('employee', 'project')]);
    await expect(
      guardWith(projectOnly).canActivate(contextFor(Sample, handler)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(guardWith(owner).canActivate(contextFor(Sample, handler))).resolves.toBe(true);
  });

  it('requires every stacked requirement (AND)', async () => {
    const { Sample, handler } = makeController((p, n, d) => {
      RequirePermission('task.read', projectResolver)(p, n, d);
      RequirePermission('social.publish', projectResolver)(p, n, d);
    });
    const pm = principalWith([grantAt('project_manager', 'project')]);
    await expect(guardWith(pm).canActivate(contextFor(Sample, handler))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(guardWith(owner).canActivate(contextFor(Sample, handler))).resolves.toBe(true);
  });

  it('merges class-level and handler-level requirements (AND)', async () => {
    const { Sample, handler } = makeController(
      (p, n, d) => RequirePermission('task.read', projectResolver)(p, n, d),
      [RequirePermission('social.publish', projectResolver)],
    );
    const reader = principalWith([grantAt('employee', 'project')]);
    await expect(guardWith(reader).canActivate(contextFor(Sample, handler))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(guardWith(owner).canActivate(contextFor(Sample, handler))).resolves.toBe(true);
  });

  it('passes the principal, request and execution context to the resolver', async () => {
    const seen = vi.fn(() => resourceAt(CHAIN));
    const { Sample, handler } = makeController((p, n, d) =>
      RequirePermission('task.read', seen)(p, n, d),
    );
    const request = { params: { id: PROJECT } };
    const ctx = contextFor(Sample, handler, request);
    await guardWith(owner).canActivate(ctx);
    expect(seen).toHaveBeenCalledWith({ principal: owner, request, executionContext: ctx });
  });

  it('supports async resolvers and lets their errors (for example 404 concealment) propagate', async () => {
    const hidden: ResourceResolver = async () => {
      throw new NotFoundException();
    };
    const { Sample, handler } = makeController((p, n, d) =>
      RequirePermission('task.read', hidden)(p, n, d),
    );
    await expect(guardWith(owner).canActivate(contextFor(Sample, handler))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const later: ResourceResolver = async () => resourceAt(CHAIN);
    const ok = makeController((p, n, d) => RequirePermission('task.read', later)(p, n, d));
    await expect(guardWith(owner).canActivate(contextFor(ok.Sample, ok.handler))).resolves.toBe(
      true,
    );
  });

  it('denies when the resolver returns a malformed or foreign resource', async () => {
    const bad = makeController((p, n, d) =>
      RequirePermission('task.read', (() => undefined) as never)(p, n, d),
    );
    await expect(
      guardWith(owner).canActivate(contextFor(bad.Sample, bad.handler)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const foreign = makeController((p, n, d) =>
      RequirePermission('task.read', () => ({ organizationId: 'org-9', scopes: [] }))(p, n, d),
    );
    await expect(
      guardWith(owner).canActivate(contextFor(foreign.Sample, foreign.handler)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('reports every decision to onDecision, allow and deny', async () => {
    const events: PermissionDecisionEvent[] = [];
    const guard = guardWith(owner, (e) => void events.push(e));
    const a = makeController((p, n, d) => RequirePermission('task.read', projectResolver)(p, n, d));
    await guard.canActivate(contextFor(a.Sample, a.handler));
    const employee = principalWith([grantAt('employee', 'project')]);
    const denying = guardWith(employee, (e) => void events.push(e));
    const b = makeController((p, n, d) =>
      RequirePermission('org.manage', projectResolver)(p, n, d),
    );
    await denying.canActivate(contextFor(b.Sample, b.handler)).catch(() => undefined);
    expect(events.map((e) => [e.requirement.permission, e.decision.allowed])).toEqual([
      ['task.read', true],
      ['org.manage', false],
    ]);
  });

  it('fails closed when the audit hook throws', async () => {
    const guard = guardWith(owner, () => {
      throw new Error('audit sink down');
    });
    const a = makeController((p, n, d) => RequirePermission('task.read', projectResolver)(p, n, d));
    await expect(guard.canActivate(contextFor(a.Sample, a.handler))).rejects.toThrow(
      'audit sink down',
    );
  });

  describe('routes without requirements (global guard)', () => {
    it('denies undeclared routes by default', async () => {
      const { Sample, handler } = makeController(() => undefined);
      await expect(
        guardWith(owner).canActivate(contextFor(Sample, handler)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('allows routes explicitly marked with SkipPermissionCheck, on the handler or the class', async () => {
      const onHandler = makeController((p, n, d) => SkipPermissionCheck()(p, n, d));
      await expect(
        guardWith(undefined).canActivate(contextFor(onHandler.Sample, onHandler.handler)),
      ).resolves.toBe(true);
      const onClass = makeController(() => undefined, [SkipPermissionCheck()]);
      await expect(
        guardWith(undefined).canActivate(contextFor(onClass.Sample, onClass.handler)),
      ).resolves.toBe(true);
    });

    it('closes a route without a permission to support operators unless it is marked SupportReadable', async () => {
      const support = principalWith([grantAt('owner', 'org')], { membershipType: 'support' });
      const open = makeController((p, n, d) => SkipPermissionCheck()(p, n, d));
      await expect(
        guardWith(support).canActivate(contextFor(open.Sample, open.handler)),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        guardWith(owner).canActivate(contextFor(open.Sample, open.handler)),
      ).resolves.toBe(true);
      const marked = makeController((p, n, d) => {
        SkipPermissionCheck()(p, n, d);
        SupportReadable()(p, n, d);
      });
      await expect(
        guardWith(support).canActivate(contextFor(marked.Sample, marked.handler)),
      ).resolves.toBe(true);
      // The mark alone opens nothing.
      const markOnly = makeController((p, n, d) => SupportReadable()(p, n, d));
      await expect(
        guardWith(support).canActivate(contextFor(markOnly.Sample, markOnly.handler)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('SkipPermissionCheck never overrides a declared requirement', async () => {
      const { Sample, handler } = makeController((p, n, d) => {
        SkipPermissionCheck()(p, n, d);
        RequirePermission('org.manage', projectResolver)(p, n, d);
      });
      await expect(
        guardWith(undefined).canActivate(contextFor(Sample, handler)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      const employee = principalWith([grantAt('employee', 'project')]);
      await expect(
        guardWith(employee).canActivate(contextFor(Sample, handler)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});

describe('Nest integration (real HTTP)', () => {
  let app: INestApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  function buildController() {
    class ItemsController {
      read() {
        return { ok: 'read' };
      }
      write() {
        return { ok: 'write' };
      }
      health() {
        return { ok: 'health' };
      }
    }
    const proto = ItemsController.prototype;
    const d = (name: 'read' | 'write' | 'health') => Object.getOwnPropertyDescriptor(proto, name)!;
    Controller('items')(ItemsController);
    Get('read')(proto, 'read', d('read'));
    Get('write')(proto, 'write', d('write'));
    Get('health')(proto, 'health', d('health'));
    const byHeader: ResourceResolver<{ headers: Record<string, string> }> = ({ request }) => ({
      organizationId: ORG,
      scopes: CHAIN.map((s) =>
        s.type === 'project' ? { ...s, id: request.headers['x-project'] ?? s.id } : s,
      ),
    });
    RequirePermission('task.read', byHeader as ResourceResolver)(proto, 'read', d('read'));
    RequirePermission('task.assign', byHeader as ResourceResolver)(proto, 'write', d('write'));
    SkipPermissionCheck()(proto, 'health', d('health'));
    return ItemsController;
  }

  async function start(options: PermissionsModuleOptions | 'async', useGlobalGuard = false) {
    const Controller_ = buildController();
    class SourceModule {}
    Module({
      providers: [{ provide: 'PRINCIPAL_SOURCE', useValue: { resolve: () => pmOnProject } }],
      exports: ['PRINCIPAL_SOURCE'],
    })(SourceModule);
    const moduleBuilder = Test.createTestingModule({
      imports: [
        options === 'async'
          ? PermissionsModule.forRootAsync({
              inject: ['PRINCIPAL_SOURCE'] as never[],
              imports: [SourceModule],
              useFactory: ((source: PrincipalResolver) => ({ principalResolver: source })) as never,
            })
          : PermissionsModule.forRoot(options),
      ],
      controllers: [Controller_],
    });
    const compiled = await moduleBuilder.compile();
    app = compiled.createNestApplication();
    if (useGlobalGuard) app.useGlobalGuards(compiled.get(PermissionsGuard));
    await app.listen(0, '127.0.0.1');
    return (await app.getUrl()).replace('[::1]', '127.0.0.1');
  }

  const pmOnProject = principalWith([grantAt('project_manager', 'project', PROJECT)]);
  const headerPrincipal = (req: unknown): Principal | undefined =>
    (req as { headers?: Record<string, string> }).headers?.['x-user'] ? pmOnProject : undefined;
  const resolver: PrincipalResolver = {
    resolve: (ctx) => headerPrincipal(ctx.switchToHttp().getRequest()),
  };

  it('wires the guard through DI: 401, 200, 403 and per-resource scoping', async () => {
    const base = await start({ principalResolver: resolver });
    const anon = await fetch(`${base}/items/read`);
    expect(anon.status).toBe(401);

    const ok = await fetch(`${base}/items/read`, { headers: { 'x-user': USER } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: 'read' });

    const otherProject = await fetch(`${base}/items/read`, {
      headers: { 'x-user': USER, 'x-project': 'proj-other' },
    });
    expect(otherProject.status).toBe(403);
    expect(await otherProject.json()).toMatchObject({
      code: 'FORBIDDEN',
      message: 'Access denied',
    });
  });

  it('supports forRootAsync with injected dependencies', async () => {
    const base = await start('async');
    expect((await fetch(`${base}/items/write`)).status).toBe(200);
    expect(
      (await fetch(`${base}/items/write`, { headers: { 'x-project': 'proj-other' } })).status,
    ).toBe(403);
  });

  it('forRootAsync works without imports or inject', () => {
    const dynamic = PermissionsModule.forRootAsync({
      useFactory: (() => ({ principalResolver: resolver })) as never,
    });
    expect(dynamic.imports).toEqual([]);
    expect(dynamic.global).toBe(true);
  });

  it('works as a global guard: undeclared routes are denied, skipped routes are open', async () => {
    const base = await start({ principalResolver: resolver }, true);
    expect((await fetch(`${base}/items/health`)).status).toBe(200);
    expect((await fetch(`${base}/items/read`)).status).toBe(401);
  });
});
