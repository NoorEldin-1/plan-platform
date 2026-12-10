import { Module, type DynamicModule, type ModuleMetadata } from '@nestjs/common';
import { PermissionsGuard } from './guard.js';
import { PERMISSIONS_OPTIONS } from './tokens.js';
import type { PermissionsModuleOptions } from './types.js';

export interface PermissionsModuleAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: unknown[];
  useFactory: (...args: never[]) => PermissionsModuleOptions | Promise<PermissionsModuleOptions>;
}

/** Global module wiring the guard's options. Use `forRoot` or `forRootAsync`. */
export class PermissionsModule {
  static forRoot(options: PermissionsModuleOptions): DynamicModule {
    return {
      module: PermissionsModule,
      global: true,
      providers: [{ provide: PERMISSIONS_OPTIONS, useValue: options }, PermissionsGuard],
      exports: [PERMISSIONS_OPTIONS, PermissionsGuard],
    };
  }

  static forRootAsync(options: PermissionsModuleAsyncOptions): DynamicModule {
    return {
      module: PermissionsModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: PERMISSIONS_OPTIONS,
          useFactory: options.useFactory,
          inject: (options.inject ?? []) as never[],
        },
        PermissionsGuard,
      ],
      exports: [PERMISSIONS_OPTIONS, PermissionsGuard],
    };
  }
}

Module({})(PermissionsModule);
