/**
 * Form logic of the builder's side panel (task 4.2): fields generated from an action's input JSON Schema (as
 * returned by `GET /automation/actions`), the text the author types, and the value stored in the draft. Pure.
 *
 * Any text field may hold a `{{trigger.*}}` / `{{run.id}}` placeholder, including number and list fields: the
 * engine resolves it at run time and the API validates the reference on publish.
 */

export type FieldKind = 'text' | 'textarea' | 'number' | 'enum' | 'boolean' | 'list' | 'json';

export interface FieldSpec {
  name: string;
  kind: FieldKind;
  required: boolean;
  options?: string[];
  /** e.g. `uuid`, `date` (shown as a hint). */
  format?: string;
  maxLength?: number;
}

export type FieldError = 'required' | 'number' | 'json';

type Schema = Record<string, unknown>;
const isRecord = (v: unknown): v is Schema => !!v && typeof v === 'object' && !Array.isArray(v);

const PLACEHOLDER_ONLY = /^\{\{\s*[A-Za-z0-9_.]+\s*\}\}$/;

/** One field per property of an object schema, required ones first, otherwise in declaration order. */
export function fieldsOf(schema: unknown): FieldSpec[] {
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const fields = Object.entries(schema.properties).map(([name, raw]) => {
    const p = isRecord(raw) ? raw : {};
    const spec: FieldSpec = { name, kind: kindOf(name, p), required: required.has(name) };
    if (Array.isArray(p.enum)) spec.options = p.enum.map(String);
    const format =
      typeof p.format === 'string'
        ? p.format
        : isRecord(p.items) && typeof p.items.format === 'string'
          ? p.items.format
          : undefined;
    if (format) spec.format = format;
    if (typeof p.maxLength === 'number') spec.maxLength = p.maxLength;
    return spec;
  });
  return [...fields.filter((f) => f.required), ...fields.filter((f) => !f.required)];
}

function kindOf(name: string, p: Schema): FieldKind {
  if (Array.isArray(p.enum)) return 'enum';
  switch (p.type) {
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'array':
      return 'list';
    case 'object':
      return 'json';
    case 'string':
      return typeof p.maxLength === 'number' && p.maxLength > 500 ? 'textarea' : 'text';
    default:
      // Unrepresentable or untyped input (`{}`): free JSON.
      return Object.keys(p).length === 0 || name === 'data' ? 'json' : 'text';
  }
}

/** The text shown in a field for a stored value. */
export function toFieldText(spec: FieldSpec, value: unknown): string {
  if (value === undefined || value === null) return '';
  switch (spec.kind) {
    case 'list':
      return Array.isArray(value) ? value.map((v) => String(v)).join(', ') : String(value);
    case 'json':
      return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    default:
      return String(value);
  }
}

/**
 * Typed text -> stored value. `value: undefined` means "leave the key out" (an empty optional field). A field that
 * does not parse reports an error and keeps its previous stored value.
 */
export function fromFieldText(
  spec: FieldSpec,
  text: string,
): { value?: unknown; error?: FieldError } {
  const s = spec.kind === 'textarea' || spec.kind === 'json' ? text : text.trim();
  if (s.trim() === '') return spec.required ? { error: 'required' } : {};
  switch (spec.kind) {
    case 'number': {
      if (PLACEHOLDER_ONLY.test(s)) return { value: s };
      const n = Number(s);
      return Number.isFinite(n) ? { value: n } : { error: 'number' };
    }
    case 'boolean':
      return { value: s === 'true' };
    case 'list': {
      const items = s
        .split(/[,\n]/)
        .map((x) => x.trim())
        .filter(Boolean);
      return items.length ? { value: items } : spec.required ? { error: 'required' } : {};
    }
    case 'json': {
      try {
        const v: unknown = JSON.parse(s);
        return isRecord(v) ? { value: v } : { error: 'json' };
      } catch {
        return { error: 'json' };
      }
    }
    default:
      return { value: s };
  }
}

/** Sets or clears one key of an action input (immutably). */
export function setInput(
  input: Record<string, unknown>,
  name: string,
  value: unknown,
): Record<string, unknown> {
  const next = { ...input };
  if (value === undefined) delete next[name];
  else next[name] = value;
  return next;
}

/** Required fields of the schema that the input does not fill yet (checked before saving or publishing). */
export function missingRequired(schema: unknown, input: Record<string, unknown>): string[] {
  return fieldsOf(schema)
    .filter((f) => f.required)
    .filter((f) => {
      const v = input[f.name];
      return v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
    })
    .map((f) => f.name);
}
