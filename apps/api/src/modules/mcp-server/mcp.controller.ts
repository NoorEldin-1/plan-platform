import {
  Controller,
  Delete,
  Get,
  HttpException,
  Inject,
  Logger,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { TokenVerificationError, type JwtVerifier } from '@plan/auth';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { AUTH_ERROR } from '../../auth/auth.errors.js';
import { extractBearerToken, JWT_VERIFIER } from '../../auth/auth.guard.js';
import { Public } from '../../auth/decorators.js';
import { IdentityService } from '../../auth/identity.service.js';
import { MembershipService } from '../../auth/membership.service.js';
import { hasMfa, MFA_CONFIG, type MfaConfig } from '../../common/security/mfa.js';
import {
  RATE_LIMIT_CONFIG,
  RATE_LIMIT_STORE,
  type RateLimitConfig,
} from '../../common/security/rate-limit.config.js';
import type { RateLimitStore } from '../../common/security/rate-limit.store.js';
import {
  maskArgs,
  passesGate,
  ToolRunner,
  type ToolContext,
  type ToolDef,
} from '../agent-tools/index.js';
import type { Actor } from '../organizations/actor.js';
import { FeatureCheckedInHandler } from '../tenant-settings/require-feature.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { GUIDE_SECTIONS, renderSection } from './help/guide-help.js';
import { helpTools } from './help/help.tools.js';
import { approvalPath, McpApprovalsService } from './mcp-approvals.service.js';
import { McpConnectionsService } from './mcp-connections.service.js';
import { McpClientNames } from './mcp-client-names.js';
import { withLinks } from './mcp-links.js';
import { PROMPTS, SERVER_INSTRUCTIONS } from './mcp-prompts.js';
import { McpConfirmations } from './mcp-confirmation.js';
import { MCP_CONFIG, resourceMetadataUrl, type McpConfig } from './mcp.config.js';
import { MCP_CONFIRMATIONS } from './mcp-server.tokens.js';
import { isPatShaped, McpTokensService, type McpScope } from './mcp-tokens.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Tool calls per user per organization per minute. */
export const MCP_CALLS_PER_MINUTE = 60;
/** Tool calls one request may carry (a JSON-RPC batch). */
export const MCP_MAX_BATCH_CALLS = 20;

type Req = IncomingMessage & { body?: unknown; correlationId?: string };
type Res = ServerResponse;

class McpHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

interface McpCaller {
  actor: Actor;
  scopes: McpScope[];
  /** The OAuth sign-in proved a second factor. An access token (PAT) never does. */
  mfa: boolean;
  /** The app's name, as it gave it when it connected (audit, approvals). */
  clientName?: string;
}

const GUIDE_URI = 'plan://guide/';

/**
 * MCP endpoint of one organization (Streamable HTTP, stateless: every POST carries its own credentials).
 * Credentials: an OAuth access token from the Plane identity provider (audience `plan-api`), or a personal access
 * token (`plan_pat_...`) of this organization. Authentication is done here instead of by the global `AuthGuard`
 * because MCP clients need the RFC 9728 `WWW-Authenticate` challenge, and the organization comes from the path.
 * The membership is re-read on every call (suspension and removal apply at once), and so are the connection (the
 * person or an administrator may have cut it) and whether the login is disabled. Feature flag `mcp.server`.
 * Tools are the shared registry (`agent-tools`): the same permission checks, services and audit as the app.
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
    private readonly tokens: McpTokensService,
    private readonly runner: ToolRunner,
    private readonly clientNames: McpClientNames,
    private readonly approvals: McpApprovalsService,
    private readonly connections: McpConnectionsService,
    @Inject(MCP_CONFIRMATIONS) private readonly confirmations: McpConfirmations,
    @Inject(RATE_LIMIT_STORE) private readonly limits: RateLimitStore,
    @Inject(RATE_LIMIT_CONFIG) private readonly rates: RateLimitConfig,
    @Inject(MFA_CONFIG) private readonly mfa: MfaConfig,
  ) {}

  @Post(':organizationId')
  async handle(
    @Param('organizationId') organizationId: string,
    @Req() req: Req,
    @Res() res: Res,
  ): Promise<void> {
    try {
      const messages = [req.body].flat() as ({ method?: unknown; params?: unknown } | null)[];
      const init = messages.find((m) => m?.method === 'initialize');
      const given = (init?.params as { clientInfo?: { name?: unknown } } | undefined)?.clientInfo
        ?.name;
      const clientName =
        typeof given === 'string' ? given.trim().slice(0, 60).trim() || undefined : undefined;
      const caller = await this.authenticate(req, organizationId, clientName);
      // Every call of a batch counts on its own, before the batch is looked at any further.
      const calls = messages.filter((m) => m?.method === 'tools/call').length;
      for (let i = 0; i < calls; i++) {
        const d = await this.limits.hit(
          `mcp:calls:${caller.actor.userId}:${caller.actor.organizationId}`,
          MCP_CALLS_PER_MINUTE,
          60_000,
        );
        if (!d.allowed)
          throw new McpHttpError(429, 'RATE_LIMITED', 'Too many tool calls; slow down', {
            'Retry-After': String(d.retryAfterSeconds),
          });
      }
      if (calls > MCP_MAX_BATCH_CALLS)
        throw new McpHttpError(
          400,
          'VALIDATION_FAILED',
          `At most ${MCP_MAX_BATCH_CALLS} tool calls in one request`,
        );
      if (clientName) await this.clientNames.remember(caller.actor, clientName);

      const server = this.buildServer(caller);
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
    clientName?: string,
  ): Promise<McpCaller> {
    if (!UUID.test(rawOrganizationId)) throw new McpHttpError(404, 'NOT_FOUND', 'Unknown endpoint');
    const organizationId = rawOrganizationId.toLowerCase();
    const challenge = (extra = ''): Record<string, string> => ({
      'WWW-Authenticate': `Bearer resource_metadata="${resourceMetadataUrl(this.config, organizationId)}"${extra}`,
    });
    const invalid = (message = 'Invalid access token'): McpHttpError =>
      new McpHttpError(
        401,
        AUTH_ERROR.UNAUTHENTICATED,
        message,
        challenge(', error="invalid_token"'),
      );

    const token = extractBearerToken(req);
    if (!token)
      throw new McpHttpError(
        401,
        AUTH_ERROR.UNAUTHENTICATED,
        'Authentication required',
        challenge(),
      );

    let userId: string;
    let scopes: McpScope[];
    let mfa = false;
    /** `sid` of the OAuth token; undefined for a personal access token. */
    let oauth: { sessionId: unknown } | undefined;
    if (isPatShaped(token)) {
      const pat = await this.tokens.verify(token, organizationId);
      if (!pat) throw invalid();
      userId = pat.userId;
      scopes = pat.scopes;
    } else {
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
          throw invalid();
        }
        throw error;
      }
      userId = (await this.identities.resolveUser(identity)).id;
      scopes = ['read', 'write'];
      mfa = hasMfa(identity.claims as Record<string, unknown>, this.mfa);
      oauth = { sessionId: identity.claims.sid };
    }
    if (await this.connections.isDisabled(userId)) throw invalid();

    let actor: Actor;
    try {
      actor = await this.memberships.buildActorForMembership(
        userId,
        organizationId,
        req.correlationId,
      );
    } catch (error) {
      const body = (error as { getResponse?(): unknown }).getResponse?.() as
        { code?: string; message?: string } | undefined;
      // Not a member: same answer as an unknown organization (no existence oracle).
      if (body?.code === AUTH_ERROR.NOT_A_MEMBER)
        throw new McpHttpError(404, 'NOT_FOUND', 'Unknown endpoint');
      if (body?.code) throw new McpHttpError(403, body.code, body.message ?? 'Forbidden');
      throw error;
    }
    if (actor.principal.membershipType === 'client')
      throw new McpHttpError(403, 'PORTAL_ONLY', 'Client accounts can only use the client portal');
    if (!(await this.flags.isEnabled(organizationId, 'mcp.server')))
      throw new McpHttpError(404, 'NOT_FOUND', 'Unknown endpoint');
    let name = clientName;
    if (oauth) {
      const connection = await this.connections.touch(
        organizationId,
        userId,
        oauth.sessionId,
        clientName,
      );
      if (!connection) throw invalid();
      if (connection.cut)
        throw invalid(
          'This app was disconnected in Plane. To use it again: sign out of Plane, then connect the app again',
        );
      name ??= connection.clientName ?? undefined;
    }
    name ??= await this.clientNames.recall(actor);
    return {
      actor: { ...actor, channel: 'mcp' },
      scopes,
      mfa,
      ...(name ? { clientName: name } : {}),
    };
  }

  private buildServer(caller: McpCaller): Server {
    const server = new Server(
      { name: 'plan', version: '1.4.2' },
      {
        capabilities: { tools: {}, prompts: {}, resources: {} },
        instructions: SERVER_INSTRUCTIONS,
      },
    );
    const allowed = (t: ToolDef): boolean => t.kind === 'read' || caller.scopes.includes('write');
    const help = helpTools({
      origin: this.config.publicOrigin,
      memberships: this.memberships,
      usable: async (actor) =>
        new Set((await this.runner.list(actor, 'mcp')).filter(allowed).map((t) => t.name)),
    });

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      const tools = (await this.runner.list(caller.actor, 'mcp')).filter(allowed);
      return { tools: [...tools, ...help].map(toMcpTool) };
    });

    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: PROMPTS.map(({ name, title, description, arguments: args }) => ({
        name,
        title,
        description,
        arguments: args,
      })),
    }));

    server.setRequestHandler(GetPromptRequestSchema, async (request) => {
      const prompt = PROMPTS.find((p) => p.name === request.params.name);
      if (!prompt)
        throw new McpError(ErrorCode.InvalidParams, `Unknown prompt: ${request.params.name}`);
      const args = request.params.arguments ?? {};
      const missing = prompt.arguments.filter((a) => a.required && !args[a.name]?.trim());
      if (missing.length)
        throw new McpError(
          ErrorCode.InvalidParams,
          `Missing argument(s): ${missing.map((a) => a.name).join(', ')}`,
        );
      return {
        description: prompt.description,
        messages: [{ role: 'user', content: { type: 'text', text: prompt.text(args) } }],
      };
    });

    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: GUIDE_SECTIONS.map((s) => ({
        uri: `${GUIDE_URI}${s.id}`,
        name: `guide-${s.id}`,
        title: s.title.en,
        description: `Plane user guide (source "plan-guide", /guide#${s.id}). ${s.intro.en} (Arabic: add ?lang=ar)`,
        mimeType: 'text/markdown',
      })),
    }));

    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const { uri } = request.params;
      const m = /^plan:\/\/guide\/([a-z0-9-]+)\/?(?:\?lang=(en|ar))?$/i.exec(uri);
      const section = m && GUIDE_SECTIONS.find((s) => s.id === m[1]!.toLowerCase());
      if (!section) throw new McpError(ErrorCode.InvalidParams, `Unknown resource: ${uri}`);
      const lang = m[2]?.toLowerCase() === 'ar' ? 'ar' : 'en';
      return {
        contents: [
          {
            uri,
            mimeType: 'text/markdown',
            text: renderSection(section, lang),
            _meta: {
              source: 'plan-guide',
              sectionId: section.id,
              guidePath: `/guide#${section.id}`,
            },
          },
        ],
      };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
      const { name } = request.params;
      const { confirmation, ...args } = request.params.arguments ?? {};
      const helpDef = help.find((t) => t.name === name);
      if (helpDef) {
        const parsed = helpDef.input.safeParse(args);
        if (!parsed.success)
          return toolError(
            'VALIDATION',
            parsed.error.issues
              .map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`)
              .join('; '),
          );
        const data = await helpDef.run(caller.actor, parsed.data, { channel: 'mcp' });
        return { content: [{ type: 'text', text: JSON.stringify(data) }] };
      }
      const def = (await this.runner.list(caller.actor, 'mcp')).find((t) => t.name === name);
      if (def && !allowed(def))
        return toolError('FORBIDDEN', 'This token has the read scope only: it cannot change data');

      const { clientName } = caller;
      const ctx: ToolContext = {
        channel: 'mcp',
        mfa: caller.mfa,
        ...(clientName ? { clientName } : {}),
      };
      if (def?.sensitive) {
        const parsed = def.input.safeParse(args);
        if (!parsed.success)
          return toolError(
            'VALIDATION',
            parsed.error.issues
              .map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`)
              .join('; '),
          );
        if (!passesGate(caller.actor.principal, def))
          return toolError('FORBIDDEN', 'You do not have permission to do this');
        // Nobody is asked to approve what would be refused afterwards.
        const stepUp = await this.runner.refuseWithoutMfa(caller.actor, def, ctx);
        if (stepUp) return toolError(stepUp.code, stepUp.message);
        // Protected: the person decides in Plane. Nothing this answer holds, and no `confirmation`, lets it through.
        if (needsWebApproval(def, parsed.data as Record<string, unknown>)) {
          const gate = await this.webApproval(caller.actor, def, args, clientName);
          if (gate) return gate;
        } else if (typeof confirmation !== 'string' || confirmation === '') {
          const pending = {
            status: 'confirmation_required',
            summary: `${def.description} Arguments: ${JSON.stringify(maskArgs(def, args))}`,
            confirmation: this.confirmations.issue(caller.actor, name, args),
            expiresInSeconds: 300,
            next: 'Show the summary to the user. Only if they agree, call this tool again with the same arguments plus "confirmation".',
          };
          return {
            content: [{ type: 'text', text: JSON.stringify(pending) }],
            structuredContent: pending,
          };
        } else if (!(await this.confirmations.consume(caller.actor, name, args, confirmation)))
          return toolError(
            'CONFIRMATION_INVALID',
            'The confirmation is invalid, expired, already used, or for other arguments: call again without "confirmation" to get a new one',
          );
      }

      if (def?.usesAi) {
        const wait = await this.aiLimit(caller.actor.userId);
        if (wait > 0)
          return toolError('RATE_LIMITED', `Too many AI requests: try again in ${wait} seconds`);
      }
      const result = await this.runner.run(caller.actor, name, args, ctx);
      if (!result.ok) return toolError(result.code, result.message);
      const data = withLinks(name, result.data, args, this.config.publicOrigin);
      const payload = result.truncated ? { data, truncated: true } : data;
      return { content: [{ type: 'text', text: JSON.stringify(payload ?? null) }] };
    });
    return server;
  }

  /** Counts one model call in the same per-user bucket as `@RateLimit('ai')`. Seconds to wait; 0 = go on. */
  private async aiLimit(userId: string): Promise<number> {
    if (!this.rates.enabled) return 0;
    const d = await this.limits.hit(
      `ai:user:${userId}`,
      this.rates.buckets.ai,
      this.rates.windowMs,
    );
    return d.allowed ? 0 : d.retryAfterSeconds;
  }

  /** The answer to a protected call that may not run yet; null when its person approved it (that uses it up). */
  private async webApproval(
    actor: Actor,
    def: ToolDef,
    args: Record<string, unknown>,
    clientName?: string,
  ): Promise<CallToolResult | null> {
    let gate;
    try {
      gate = await this.approvals.gate(actor, def, args, clientName);
    } catch (error) {
      if (error instanceof HttpException) return toolError('CONFLICT', error.message);
      throw error;
    }
    if (gate.state === 'approved') return null;
    if (gate.state === 'rejected')
      return toolError(
        'REJECTED',
        'The person rejected this action in Plane. Do not ask for it again unless they tell you to.',
      );
    const waiting = {
      status: 'approval_required',
      code: 'CONFIRMATION_PENDING',
      summary: gate.summary,
      approveAt: `${this.config.publicOrigin}${approvalPath(gate.id)}`,
      expiresInSeconds: gate.expiresInSeconds,
      next: 'Nothing was done. Give the person this link: they approve it in Plane themselves. Then call this tool again with the same arguments.',
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(waiting) }],
      structuredContent: waiting,
    };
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
    for (const [k, v] of Object.entries(error.headers)) res.setHeader(k, v);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: error.code, message: error.message }));
  }
}

const needsWebApproval = (def: ToolDef, args: Record<string, unknown>): boolean =>
  typeof def.approval === 'function' ? def.approval(args) : def.approval === 'web';

function toolError(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `${code}: ${message}` }] };
}

/** The MCP description of one registry tool (JSON Schema of its input; sensitive tools take `confirmation`). */
export function toMcpTool(def: ToolDef): Tool {
  const schema = z.toJSONSchema(def.input, { io: 'input', unrepresentable: 'any' }) as Record<
    string,
    unknown
  > & { properties?: Record<string, unknown> };
  delete schema.$schema;
  const web = def.approval === 'web';
  if (def.sensitive && !web)
    schema.properties = {
      ...(schema.properties ?? {}),
      confirmation: {
        type: 'string',
        description: 'The confirmation token returned by the first call, after the user agreed.',
      },
    };
  return {
    name: def.name,
    description: web
      ? `${def.description} PROTECTED: the first call only returns a link; the person approves it in Plane, then call again.`
      : def.sensitive
        ? `${def.description} SENSITIVE: the first call only returns a summary to confirm with the user.`
        : def.description,
    inputSchema: { ...schema, type: 'object' } as Tool['inputSchema'],
    annotations: {
      readOnlyHint: def.kind === 'read',
      destructiveHint: def.sensitive,
      openWorldHint: false,
    },
  };
}
