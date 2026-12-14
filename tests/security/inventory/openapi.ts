import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The HTTP inventory: every operation of the COMMITTED `docs/api/openapi.json` (CI fails on drift between that file
 * and the controllers, so this is the real route table). Nothing here is hand-listed.
 */
export const OPENAPI_PATH = fileURLToPath(
  new URL('../../../docs/api/openapi.json', import.meta.url),
);

export type Access = 'public' | 'identity' | 'authenticated' | 'permission';
export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface JsonSchema {
  type?: string | string[];
  format?: string;
  pattern?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  additionalProperties?: boolean | JsonSchema;
  $ref?: string;
}

export interface Operation {
  /** `METHOD /path/{param}` exactly as in the document: the ledger key. */
  key: string;
  method: Method;
  /** Path template without the `/api/v1` server prefix. */
  path: string;
  access: Access;
  permissions: readonly string[];
  pathParams: readonly string[];
  body: JsonSchema | undefined;
  query: readonly QueryParam[];
  source: string;
}

export interface QueryParam {
  name: string;
  required: boolean;
  schema: JsonSchema;
}

interface RawOperation {
  'x-access'?: Access;
  'x-required-permissions-any-of'?: string[];
  parameters?: {
    name?: string;
    in?: string;
    required?: boolean;
    schema?: JsonSchema;
    $ref?: string;
  }[];
  'x-source'?: string;
  requestBody?: { content?: Record<string, { schema?: JsonSchema }> };
}

export interface OpenApiDocument {
  servers: { url: string }[];
  paths: Record<string, Record<string, RawOperation>>;
}

export function loadOpenApi(path = OPENAPI_PATH): OpenApiDocument {
  return JSON.parse(readFileSync(path, 'utf8')) as OpenApiDocument;
}

const METHODS: readonly Method[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export function operations(doc: OpenApiDocument = loadOpenApi()): Operation[] {
  const out: Operation[] = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [m, raw] of Object.entries(item)) {
      const method = m.toUpperCase() as Method;
      if (!METHODS.includes(method)) continue;
      out.push({
        key: `${method} ${path}`,
        method,
        path,
        access: raw['x-access'] ?? 'permission',
        permissions: raw['x-required-permissions-any-of'] ?? [],
        pathParams: [...path.matchAll(/\{([^}]+)\}/g)].map((x) => x[1]!),
        body: raw.requestBody?.content?.['application/json']?.schema,
        query: (raw.parameters ?? [])
          .filter((p) => p.in === 'query' && p.name)
          .map((p) => ({ name: p.name!, required: p.required === true, schema: p.schema ?? {} })),
        source: raw['x-source'] ?? '',
      });
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/** The server prefix every path is mounted under (`/api/v1`). */
export function serverPrefix(doc: OpenApiDocument = loadOpenApi()): string {
  return doc.servers[0]?.url ?? '/api/v1';
}
