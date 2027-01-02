# Plane MCP server

Plane is a [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server. Claude (claude.ai, Claude Desktop,
Claude Code) and other MCP clients can read and change Plane data for a signed-in person. The client always acts as that
person: every tool call goes through the same permission checks, services and audit log as the web app, so a client
can never see or do more than the person can.

The server is behind the tenant feature flag **`mcp.server`** (Admin → Settings, "MCP server"; off by default). While
the flag is off the endpoint answers 404, the token API answers 404 and the "Connections" page is hidden.

## Address

One endpoint per organization (Streamable HTTP, stateless; every request carries its own credentials):

```
https://<your Plane host>/api/v1/mcp/<organization id>
```

Each person finds the exact address of the current organization under their menu → **Connections**
(`/me/connections`), with a Copy button. The address is the same for everyone in the organization.

Discovery for OAuth clients:

- `401` answers carry `WWW-Authenticate: Bearer resource_metadata="…/api/v1/mcp/.well-known/oauth-protected-resource/<organization id>"`.
- The protected-resource metadata (RFC 9728) points to the Plane identity provider (Keycloak), which publishes its
  OAuth/OIDC discovery documents.

## Connecting a client

### claude.ai

1. Settings → Connectors → **Add custom connector**.
2. Name: `Plane`; URL: the address above.
3. **Advanced settings** → choose **"Your own OAuth client"**, Client ID **`plan-mcp`**, leave the client secret empty.
   "Claude's OAuth client (CIMD)" is not supported yet.
4. Add → Connect → sign in with the Plane account and allow the app on the page that follows.

### Claude Desktop

Claude Desktop uses the same Connectors as claude.ai (Settings → Connectors, same steps). A connector added on
claude.ai appears in Claude Desktop for the same Claude account.

### Claude Code

```
claude mcp add --transport http plan https://<your Plane host>/api/v1/mcp/<organization id>
```

Then run `/mcp` in Claude Code, choose `plan` and sign in in the browser.

### Muse (Meta AI)

Add the address above as an MCP server with OAuth: Client ID **`plan-mcp`**, no client secret, PKCE S256, scopes
`openid profile email`. The client accepts Muse's return address `https://agent.meta.ai/api/hatch/oauth/callback`.

### Other clients: personal access tokens

Clients that cannot do OAuth use a personal access token (PAT):

1. Connections → **Personal tokens** → name, access (**Read only** or **Read and write**), expiry (30, 90 or 365 days)
   → Create token.
2. Copy the token from the dialog. It is shown **once**; Plane stores only its SHA-256 hash.
3. Configure the client with the address above and the header:

```
Authorization: Bearer plan_pat_...
```

A token belongs to one person in one organization. It is refused in any other organization, after it expires, after it
is revoked, and when the person's membership is suspended or removed (the membership is re-read on every call).

Token API (used by the Connections page; flag `mcp.server`; any staff member, own tokens only):

| Method and path | What |
| --- | --- |
| `GET /api/v1/mcp-tokens` | List own tokens (name, prefix, scopes, created, last used, expires, revoked) |
| `POST /api/v1/mcp-tokens` | `{ name, scopes: ["read"] \| ["read","write"], expiresInDays: 30 \| 90 \| 365 }` → `{ token, item }` |
| `POST /api/v1/mcp-tokens/:id/revoke` | Revoke at once (idempotent) |

## Scopes

- OAuth sign-in: read and write (limited by the person's permissions).
- PAT `read`: only read tools are listed and callable; a write tool answers `FORBIDDEN`.
- PAT `read` + `write`: read and write tools.

In every case each tool re-checks the person's Plane permissions; a missing permission answers `FORBIDDEN`.

## Sensitive tools: confirmation

Tools marked SENSITIVE (deleting, approving, rejecting and similar) work in two steps:

1. The first call (without `confirmation`) changes nothing. It answers `status: "confirmation_required"` with a
   summary and a `confirmation` token.
2. The client shows the summary to the person. Only if they agree, it calls the same tool again with the **same
   arguments** plus `confirmation`.

A confirmation token is valid for 5 minutes, once, for that person, tool and exact arguments.

What this does **not** prove: that a person saw the summary. The token goes to the app, and an app that runs its tools
without asking can answer by itself. So the two steps protect against mistakes, not against text planted in a task or a
comment. What cannot be taken back, or gives access away, needs more:

## Protected tools: approval in Plane

Tools marked PROTECTED are approved by the person in Plane, never by the app: every `delete_*` tool, roles and their
grants, ownership, invitations, the access of clients, suspending a member, releasing a legal hold, the AI rules, feature
flags, test accounts, connecting and disconnecting social accounts, and archiving a project.

1. The call changes nothing and answers `status: "approval_required"` (`code: "CONFIRMATION_PENDING"`) with a summary and
   a link `approveAt`. The answer holds nothing that could approve it, and a `confirmation` argument is ignored.
2. The person opens the link (or the notification in Plane): **Connections → Waiting for your approval** shows the app,
   the action and the records by name. They approve or reject. Each person sees and decides only their own requests.
3. The app calls the tool again with the **same arguments**. An approval lets exactly that call through once, within
   15 minutes. Other arguments are a new request. After a rejection the same call answers `REJECTED` for 15 minutes.

Both decisions are in the audit log (`mcp_approval.approve`, `mcp_approval.reject`). The routes behind the page
(`/mcp-approvals`) have no tool, on purpose.

## Passwords of test accounts

No tool shows a stored password: a person reveals it on the project page. Storing or changing one is possible for MCP
clients only (never for the Plan Assistant), and its value is replaced by `[hidden]` in summaries, in everything that is
kept and in the audit log.

## Rate limit

60 tool calls per minute per person per organization; every call of a batch counts, and one request carries at most 20
(`400` above that). Above the limit the endpoint answers `429` with `Retry-After`. Tools that ask the built-in AI also
share the person's AI limits with the app: 30 a minute (`RATE_LIMITED`) and 100 a day.

## Audit

Every change made through MCP is written to the audit log with channel `mcp` and the client's name (from MCP
`initialize`). The audit view (Admin → Audit log) shows it as a "via <client>" badge. Creating and revoking tokens are
audited too.

## Revocation

Everything here takes effect on the next call.

- One token: Connections → Personal tokens → Revoke.
- One app connected with OAuth: Connections → **Connected apps** → Disconnect. A connection is one sign-in of the person
  (the session id of the identity provider, which stays the same when the app refreshes its token), so apps connected
  from the same browser sign-in end together. To connect again: sign out of Plane first, then connect the app.
- Somebody else's: Organization → Members → the member's menu → **AI apps and tokens**, for whoever may suspend that
  person. One of them, or all.
- Suspending or removing a member cuts all their tokens and connections in that organization; reactivating does not
  bring them back.
- A login disabled in the identity provider: refused within 5 minutes, tokens too
  (`infrastructure/ops/sync-disabled-logins.sh`).
- Everyone: turn off the `mcp.server` flag.

A connection ends by itself after 30 days; then the app asks the person to sign in again. An access token issued to an
AI app (`azp` = `plan-mcp`) opens the MCP endpoint only: the REST API and the live updates refuse it.

The `plan-mcp` client and its consent page live in the realm files. On a running Keycloak apply them with
`infrastructure/keycloak/ensure-mcp-client.sh`; apps connected before consent was required must be connected once more.
- Everyone: turn off the `mcp.server` flag.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `404` from the endpoint | The `mcp.server` flag is off for the organization, the organization id is wrong, or the person is not a member of it. |
| `401` "This app was disconnected in Plane" | The person or an administrator cut the connection. Sign out of Plane, then connect the app again. |
| `401` | No token, an expired or revoked PAT, a PAT of another organization, or an expired OAuth session: reconnect or create a new token. |
| claude.ai cannot sign in | Use "Your own OAuth client" with Client ID `plan-mcp` and no secret; CIMD is not supported yet. |
| `Invalid parameter: redirect_uri` | The app's return address is not on the `plan-mcp` client in Keycloak. Add the exact address (no wildcard) there and in `infrastructure/keycloak/realm-*.json`. |
| A write tool answers `FORBIDDEN` | The PAT is read only, or the person lacks the Plane permission for that action. |
| `approval_required` | Expected for protected tools: open the link, approve in Plane, then let the app call again. |
| `MFA_REQUIRED` | The organization asks for a second factor for administration. Sign the app in again with one; a PAT never carries one. |
| `REJECTED` | The person rejected this exact call in the last 15 minutes. |
| `confirmation_required` | Expected for sensitive tools: confirm with the person and call again with `confirmation`. |
| `429` | More than 60 calls a minute: wait for `Retry-After`. |
| No "via" badge in the audit log | The audit log records changes; reading data does not add a row. |
