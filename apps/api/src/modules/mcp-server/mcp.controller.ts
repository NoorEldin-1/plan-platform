import { Controller, Delete, Get, Inject, Logger, Param, Post, Req, Res } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { TokenVerificationError, type JwtVerifier } from '@plan/auth';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AUTH_ERROR } from '../../auth/auth.errors.js';
import { extractBearerToken, JWT_VERIFIER } from '../../auth/auth.guard.js';
import type { ActiveOrganization, AuthUser } from '../../auth/auth.types.js';
import { Public } from '../../auth/decorators.js';
import { IdentityService } from '../../auth/identity.service.js';
import { MembershipService } from '../../auth/membership.service.js';
import { FeatureCheckedInHandler } from '../tenant-settings/require-feature.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { MCP_CONFIG, resourceMetadataUrl, type McpConfig } from './mcp.config.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Req = IncomingMessage & { body?: unknown; correlationId?: string };
type Res = ServerResponse;

class McpHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly authenticate?: string,
  ) {
    super(message);
  }
}

/**
 * MCP endpoint of one organization (Streamable HTTP, stateless: every POST carries its own bearer token).
 * Authentication is done here instead of by the global `AuthGuard` because MCP clients need the RFC 9728
 * `WWW-Authenticate` challenge to discover the authorization server, and the organization comes from the path.
 * The membership is re-read on every call (suspension and removal apply at once). Feature flag `mcp.server`.
 */
@Controller('mcp')
@Public()
@SkipPermissionCheck()
@FeatureCheckedInHandler('mcp.server')
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(
    @Inject(MCP_CONFIG) private readonly config: McpConfig,
    @Inject(JWT_VERIFIER) private readonly verifier: JwtVerifier,
    private readonly identities: IdentityService,
    private readonly memberships: MembershipService,
    private readonly flags: FeatureFlagsService,
  ) {}

  @Post(':organizationId')
  async handle(
    @Param('organizationId') organizationId: string,
    @Req() req: Req,
    @Res() res: Res,
  ): Promise<void> {
    try {
      const { user, organization } = await this.authenticate(req, organizationId);
      const server = this.buildServer(user, organization);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (error instanceof McpHttpError) return this.fail(res, error);
      this.logger.error(`${req.correlationId ?? '-'} mcp request failed: ${String(error)}`);
      if (!res.headersSent) this.fail(res, new McpHttpError(500, 'INTERNAL', 'Internal error'));
    }
  }

  /** Stateless server: no SSE stream to resume and no session to delete. */
  @Get(':organizationId')
  get(@Res() res: Res): void {
    this.methodNotAllowed(res);
  }

  @Delete(':organizationId')
  remove(@Res() res: Res): void {
    this.methodNotAllowed(res);
  }

  private async authenticate(
    req: Req,
    rawOrganizationId: string,
  ): Promise<{ user: AuthUser; organization: ActiveOrganization }> {
    if (!UUID.test(rawOrganizationId)) throw new McpHttpError(404, 'NOT_FOUND', 'Unknown endpoint');
    const organizationId = rawOrganizationId.toLowerCase();
    const challenge = (extra = ''): string =>
      `Bearer resource_metadata="${resourceMetadataUrl(this.config, organizationId)}"${extra}`;

    const token = extractBearerToken(req);
    if (!token)
      throw new McpHttpError(
        401,
        AUTH_ERROR.UNAUTHENTICATED,
        'Authentication required',
        challenge(),
      );
    let identity;
    try {
      identity = await this.verifier.verify(token);
    } catch (error) {
      if (error instanceof TokenVerificationError) {
        if (error.code === 'provider_unavailable')
          throw new McpHttpError(
            503,
            AUTH_ERROR.PROVIDER_UNAVAILABLE,
            'Identity provider unavailable',
          );
        throw new McpHttpError(
          401,
          AUTH_ERROR.UNAUTHENTICATED,
          'Invalid access token',
          challenge(', error="invalid_token"'),
        );
      }
      throw error;
    }
    const user = await this.identities.resolveUser(identity);

    let organization: ActiveOrganization;
    try {
      organization = await this.memberships.loadActiveOrganization(user.id, organizationId);
    } catch (error) {
      const code = (error as { getResponse?(): unknown }).getResponse?.() as
        { code?: string; message?: string } | undefined;
      // Not a member: same answer as an unknown organization (no existence oracle).
      if (code?.code === AUTH_ERROR.NOT_A_MEMBER)
        throw new McpHttpError(404, 'NOT_FOUND', 'Unknown endpoint');
      if (code?.code) throw new McpHttpError(403, code.code, code.message ?? 'Forbidden');
      throw error;
    }
    if (organization.principal.membershipType === 'client')
      throw new McpHttpError(403, 'PORTAL_ONLY', 'Client accounts can only use the client portal');
    if (!(await this.flags.isEnabled(organizationId, 'mcp.server')))
      throw new McpHttpError(404, 'NOT_FOUND', 'Unknown endpoint');
    return { user, organization };
  }

  private buildServer(user: AuthUser, organization: ActiveOrganization): McpServer {
    const server = new McpServer({ name: 'plan', version: process.env.PLAN_VERSION ?? 'dev' });
    server.registerTool(
      'whoami',
      {
        title: 'Who am I',
        description:
          'Returns the signed-in PLAN user, the organization this connection is bound to and the roles held there.',
        annotations: { readOnlyHint: true },
      },
      () => {
        const data = {
          user: { id: user.id, email: user.email, displayName: user.displayName },
          organization: {
            id: organization.organizationId,
            name: organization.organizationName,
            slug: organization.organizationSlug,
          },
          roles: organization.roles,
        };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(data) }],
          structuredContent: data,
        };
      },
    );
    return server;
  }

  private methodNotAllowed(res: Res): void {
    res.statusCode = 405;
    res.setHeader('Allow', 'POST');
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed' },
        id: null,
      }),
    );
  }

  private fail(res: Res, error: McpHttpError): void {
    res.statusCode = error.status;
    if (error.authenticate) res.setHeader('WWW-Authenticate', error.authenticate);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: error.code, message: error.message }));
  }
}
