import { UseGuards } from '@nestjs/common';
import type { Permission } from '../index.js';
import { PermissionsGuard } from './guard.js';
import {
  PERMISSION_REQUIREMENTS_KEY,
  SKIP_PERMISSION_CHECK_KEY,
  SUPPORT_READABLE_KEY,
} from './tokens.js';
import type { PermissionRequirement, ResourceResolver } from './types.js';

type Target = object;

function appendRequirement(requirement: PermissionRequirement) {
  return (target: Target, _key?: string | symbol, descriptor?: PropertyDescriptor): void => {
    // Method decorators store on the handler; class decorators on the class.
    const holder: Target = descriptor?.value ?? target;
    const existing =
      (Reflect.getMetadata(PERMISSION_REQUIREMENTS_KEY, holder) as
        PermissionRequirement[] | undefined) ?? [];
    // Always a fresh array so stacked decorators and inheritance never share state.
    Reflect.defineMetadata(PERMISSION_REQUIREMENTS_KEY, [...existing, requirement], holder);
  };
}

/**
 * Requires `permission` on the resource returned by `resolver` (default: the
 * caller's organization). Applies {@link PermissionsGuard}. Stack several to
 * require several permissions; class-level and method-level requirements are ANDed.
 */
export function RequirePermission(
  permission: Permission,
  resolver?: ResourceResolver,
): MethodDecorator & ClassDecorator {
  const record = appendRequirement({ permission, ...(resolver ? { resolver } : {}) });
  const useGuard = UseGuards(PermissionsGuard);
  return ((target: Target, key?: string | symbol, descriptor?: PropertyDescriptor) => {
    record(target, key, descriptor);
    if (descriptor) useGuard(target, key as string | symbol, descriptor);
    else useGuard(target as never);
  }) as MethodDecorator & ClassDecorator;
}

/**
 * Marks a route as intentionally free of permission checks when
 * {@link PermissionsGuard} is registered globally (health checks, public
 * endpoints). Has no effect on routes that declare a requirement.
 */
export function SkipPermissionCheck(): MethodDecorator & ClassDecorator {
  return ((target: Target, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
    Reflect.defineMetadata(SKIP_PERMISSION_CHECK_KEY, true, descriptor?.value ?? target);
  }) as MethodDecorator & ClassDecorator;
}

/**
 * Opens a route that has no permission requirement to support operators as well. Without it such a route answers 403
 * to them: it is meant for members. Use it only for harmless context (the organization's name, which features are on)
 * or on a route whose own guard checks a permission.
 */
export function SupportReadable(): MethodDecorator & ClassDecorator {
  return ((target: Target, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
    Reflect.defineMetadata(SUPPORT_READABLE_KEY, true, descriptor?.value ?? target);
  }) as MethodDecorator & ClassDecorator;
}
