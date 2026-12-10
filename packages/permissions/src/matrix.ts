import { PERMISSIONS, type Permission } from './catalog.js';
import { DEFAULT_ROLES, DEFAULT_ROLE_KEYS } from './roles.js';

export const RBAC_MATRIX_BEGIN = '<!-- rbac-matrix:begin (generated from @plan/permissions) -->';
export const RBAC_MATRIX_END = '<!-- rbac-matrix:end -->';

function cell(key: (typeof DEFAULT_ROLE_KEYS)[number], permission: Permission): string {
  const role = DEFAULT_ROLES[key];
  if (role.permissions.includes(permission)) return 'Y';
  if (role.participantOnly.includes(permission)) return 'P';
  return '-';
}

/** Renders the default role x permission matrix as a Markdown table (single source: the code). */
export function renderRbacMatrixMarkdown(): string {
  const header = ['Permission', ...DEFAULT_ROLE_KEYS.map((k) => DEFAULT_ROLES[k].name)];
  const lines = [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => '---').join('|')}|`,
    ...PERMISSIONS.map(
      (permission) =>
        `| \`${permission}\` | ${DEFAULT_ROLE_KEYS.map((k) => cell(k, permission)).join(' | ')} |`,
    ),
  ];
  return lines.join('\n');
}
