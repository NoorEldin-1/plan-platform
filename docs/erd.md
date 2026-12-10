# Entity Relationship Diagram - Phase 1

Global tables: `users`, `permissions`. Every other table carries `organization_id` with RLS. Roles may be system-defined (organization_id null, read-only) or organization-defined.

```mermaid
erDiagram
  users ||--o{ memberships : "has"
  organizations ||--o{ memberships : "has"
  organizations ||--o{ workspaces : "contains"
  organizations ||--o{ departments : "contains"
  organizations ||--o{ teams : "contains"
  organizations ||--o{ roles : "defines"
  organizations ||--o{ invitations : "issues"
  organizations ||--o{ audit_logs : "records"
  organizations ||--o{ outbox_events : "emits"
  organizations ||--o{ idempotency_keys : "scopes"
  departments ||--o{ departments : "parent of"
  departments ||--o{ teams : "owns"
  roles ||--o{ role_permissions : "grants"
  permissions ||--o{ role_permissions : "included in"
  memberships ||--o{ membership_role_grants : "holds"
  roles ||--o{ membership_role_grants : "assigned via"
  roles ||--o{ invitations : "offered role"
  users ||--o{ audit_logs : "acts"

  users {
    uuid id PK
    text oidc_issuer
    text oidc_subject
    text email
    text display_name
    text locale
    timestamptz created_at
  }
  organizations {
    uuid id PK
    text name
    text slug
    text default_locale
    text time_zone
    text status
    timestamptz created_at
  }
  workspaces {
    uuid id PK
    uuid organization_id FK
    text name
    text status
  }
  departments {
    uuid id PK
    uuid organization_id FK
    uuid parent_id FK
    uuid manager_membership_id FK
    text name
  }
  teams {
    uuid id PK
    uuid organization_id FK
    uuid department_id FK
    text name
  }
  memberships {
    uuid id PK
    uuid organization_id FK
    uuid user_id FK
    text status
    uuid department_id FK
    uuid reports_to_membership_id FK
    timestamptz created_at
  }
  roles {
    uuid id PK
    uuid organization_id FK
    text key
    text name
    boolean is_system
  }
  permissions {
    uuid id PK
    text key
    text description
  }
  role_permissions {
    uuid role_id FK
    uuid permission_id FK
    uuid organization_id FK
  }
  membership_role_grants {
    uuid id PK
    uuid organization_id FK
    uuid membership_id FK
    uuid role_id FK
    text scope_type
    uuid scope_id
    uuid granted_by FK
    timestamptz revoked_at
  }
  invitations {
    uuid id PK
    uuid organization_id FK
    text email
    uuid role_id FK
    text token_hash
    timestamptz expires_at
    timestamptz accepted_at
    uuid invited_by FK
  }
  audit_logs {
    uuid id PK
    uuid organization_id FK
    uuid actor_user_id FK
    text operation
    text resource_type
    uuid resource_id
    jsonb summary
    text outcome
    text correlation_id
    timestamptz created_at
  }
  outbox_events {
    uuid id PK
    uuid organization_id FK
    text event_type
    uuid resource_id
    int revision
    int schema_version
    jsonb payload
    text correlation_id
    timestamptz available_at
    timestamptz dispatched_at
  }
  idempotency_keys {
    uuid id PK
    uuid organization_id FK
    text key
    text request_hash
    jsonb response
    timestamptz expires_at
  }
```

Notes:
- `scope_type` is one of organization, workspace, department, project, resource; project/resource scopes are used from Phase 2.
- Unique: `memberships(organization_id, user_id)`, `users(oidc_issuer, oidc_subject)`, `idempotency_keys(organization_id, key)`.
- `audit_logs` is append-only (no UPDATE/DELETE for the runtime role).
- Column lists are the design baseline; the Prisma schema (task 1.5) is authoritative.
