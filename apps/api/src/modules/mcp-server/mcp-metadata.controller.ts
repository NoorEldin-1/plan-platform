import { Controller, Get, Inject, NotFoundException, Param } from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { Public } from '../../auth/decorators.js';
import { FeatureCheckedInHandler } from '../tenant-settings/require-feature.js';
import { MCP_CONFIG, MCP_PATH, type McpConfig } from './mcp.config.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * OAuth 2.0 Protected Resource Metadata (RFC 9728) for the MCP endpoint: tells an MCP client which authorization
 * server (the Plane Keycloak realm) issues tokens for it. Public and static: it reveals nothing about organizations.
 */
@Controller('mcp/.well-known')
@Public()
@SkipPermissionCheck()
@FeatureCheckedInHandler('mcp.server')
export class McpMetadataController {
  constructor(@Inject(MCP_CONFIG) private readonly config: McpConfig) {}

  @Get('oauth-protected-resource')
  metadata(): Record<string, unknown> {
    return this.body(`${this.config.publicOrigin}${MCP_PATH}`);
  }

  @Get('oauth-protected-resource/:organizationId')
  orgMetadata(@Param('organizationId') organizationId: string): Record<string, unknown> {
    if (!UUID.test(organizationId)) throw new NotFoundException();
    return this.body(`${this.config.publicOrigin}${MCP_PATH}/${organizationId.toLowerCase()}`);
  }

  private body(resource: string): Record<string, unknown> {
    return {
      resource,
      authorization_servers: [this.config.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: ['openid', 'profile', 'email'],
      resource_name: 'Plane',
    };
  }
}
