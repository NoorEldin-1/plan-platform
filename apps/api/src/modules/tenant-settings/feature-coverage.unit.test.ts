import 'reflect-metadata';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Controller, Get, Post } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { FLAGGED_ROUTE_PREFIXES, flaggedRuleFor } from './flagged-routes.js';
import { RequireFeature, getRequiredFeature } from './require-feature.js';

interface RouteInfo {
  controller: string;
  path: string;
  feature: string | undefined;
  rule: ReturnType<typeof flaggedRuleFor>;
}

/** Every route of the given controller classes with the feature gate its handler or class carries. */
function routesOf(classes: Record<string, unknown>[]): RouteInfo[] {
  const out: RouteInfo[] = [];
  for (const mod of classes) {
    for (const value of Object.values(mod)) {
      if (typeof value !== 'function') continue;
      const base = Reflect.getMetadata('path', value) as string | string[] | undefined;
      if (base === undefined) continue; // not a controller
      const proto = (value as { prototype: object }).prototype;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = (proto as Record<string, unknown>)[name];
        if (typeof handler !== 'function') continue;
        const sub = Reflect.getMetadata('path', handler) as string | string[] | undefined;
        if (sub === undefined || Reflect.getMetadata('method', handler) === undefined) continue;
        const b = [base].flat()[0] ?? '';
        const h = [sub].flat()[0] ?? '';
        const path = [b, h]
          .join('/')
          .replace(/\/+/g, '/')
          .replace(/^\/|\/$/g, '');
        out.push({
          controller: value.name,
          path,
          feature: getRequiredFeature(value, handler as never),
          rule: flaggedRuleFor(path),
        });
      }
    }
  }
  return out;
}

const SRC = resolve(__dirname, '../..');
function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = resolve(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : controllerFiles(p);
    return e.name.endsWith('.controller.ts') ? [p] : [];
  });
}
const controllerModules = (await Promise.all(
  controllerFiles(resolve(SRC, '..')).map((f) => import(/* @vite-ignore */ f)),
)) as Record<string, unknown>[];

describe('flagged routes are gated (guards against forgetting @RequireFeature)', () => {
  const modules = controllerModules;

  it('finds the real controllers', () => {
    expect(routesOf(modules).length).toBeGreaterThan(100);
  });

  it('every route under a flagged prefix carries @RequireFeature with the right flag', () => {
    const wrong = routesOf(modules)
      .filter((r) => r.rule && r.feature !== r.rule.feature)
      .map((r) => `${r.controller} ${r.path}: needs @RequireFeature('${r.rule!.feature}')`);
    expect(wrong).toEqual([]);
  });

  it('lists the contract prefixes', () => {
    expect(FLAGGED_ROUTE_PREFIXES.map((r) => r.prefix)).toEqual(
      expect.arrayContaining(['automation', 'ai', 'studio/inbox']),
    );
  });

  describe('the check itself', () => {
    @Controller('automation')
    class Forgot {
      @Get('rules')
      list(): void {}
    }
    @Controller('ai')
    class Mixed {
      @Get('policy')
      policy(): void {}
      @Get('usage/summary')
      usage(): void {}
      @RequireFeature('ai')
      @Post('chat')
      chat(): void {}
      @Get('ask')
      ask(): void {}
    }
    @RequireFeature('studio.inbox')
    @Controller('studio/inbox')
    class ClassLevel {
      @Get()
      all(): void {}
    }
    @Controller('projects')
    class Other {
      @Get(':id')
      one(): void {}
    }
    const routes = routesOf([{ Forgot, Mixed, ClassLevel, Other }]);
    const bad = (r: RouteInfo) => Boolean(r.rule && r.feature !== r.rule.feature);

    it('flags a forgotten decorator and accepts gated, class-level and allowlisted routes', () => {
      expect(routes.filter(bad).map((r) => r.path)).toEqual(['automation/rules', 'ai/ask']);
      const byPath = Object.fromEntries(routes.map((r) => [r.path, r]));
      expect(byPath['ai/policy']?.rule).toBeUndefined();
      expect(byPath['ai/usage/summary']?.rule).toBeUndefined();
      expect(byPath['ai/chat']?.feature).toBe('ai');
      expect(byPath['studio/inbox']?.feature).toBe('studio.inbox');
      expect(byPath['projects/:id']?.rule).toBeUndefined();
    });

    it('does not treat a lookalike segment as a flagged prefix', () => {
      expect(flaggedRuleFor('ai-gateway/x')).toBeUndefined();
      expect(flaggedRuleFor('aim')).toBeUndefined();
      expect(flaggedRuleFor('ai')?.feature).toBe('ai');
    });
  });
});
