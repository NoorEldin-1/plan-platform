# Integrations and Readiness Register

Each item is fully prepared in code and tested against local doubles; it becomes ACTIVE only after the owner provides input and a live verification passes.

| # | Item | Prepared in | Owner provides | Activation | Status |
|---|---|---|---|---|---|
| R1 | Production/staging server, domain, TLS | 4.10, 4.11 | Server access, domain, DNS | Fill prod env, deploy script, smoke test | READY-PENDING |
| R2 | Social provider apps (9) + app review | 3.4, 3.5 | OAuth IDs/secrets, approved scopes, test accounts | Set env, connect, live check per account type | READY-PENDING |
| R3 | Real email transport | 2.11 | SMTP credentials, sender domain (SPF/DKIM) | Set env, send test | READY-PENDING |
| R4 | External LLM provider keys | 4.3 | API keys + provider policy | Gateway config, AI smoke suite | READY-PENDING |
| R5 | Production identity (Keycloak/SSO, MFA) | 1.7, 4.8 | IdP decision, SSO details | Import prod realm | READY-PENDING |
| R6 | Object storage + backup destination | 2.7, 4.11 | S3 bucket/creds, offsite target | Set env, restore drill | READY-PENDING |
| R7 | Monitoring/alert routes | 4.7 | Alert channels | Configure Alertmanager | READY-PENDING |
| R8 | Business decisions | ADRs | License, hosting jurisdiction, approval thresholds, export roles, work calendars, retention/RTO/RPO | Record in ADR, set config | PENDING DECISION |
| R9 | Provider webhooks | 3.4, 4.1 | Public URL + webhook secrets | Register endpoints, verify signatures | READY-PENDING |

## R8 notes (pending business decisions)
- Project license and distribution model.
- MVP hosting and jurisdiction.
- First supported social account types.
- Moderation and approval thresholds (e.g. budget limit triggering finance/executive step).
- Roles allowed to export reports and audit logs.
- Work calendars and holidays.
- Retention, RTO, and RPO targets.

## Local substitutes
Mailpit (email), mock social provider server, mock LLM gateway (optional Ollama), local Keycloak, SeaweedFS (S3). Capabilities stay `not_verified` until a live check passes.

## Social provider adapters (task 3.5)

Adapters live in `packages/social-connectors/src/providers/`. They are contract-tested against a network test double (`fake-net.ts`) whose responses are hand-built from each provider's public documentation. Nothing was recorded live, no test or CI step touches a real network, and no credential is in the repo. Every real capability stays `not_verified` in the capability matrix until a live check per account type.

Activation is per provider and env-driven. Set both `SOCIAL_<PROVIDER>_CLIENT_ID` and `SOCIAL_<PROVIDER>_CLIENT_SECRET` (`<PROVIDER>` is `FACEBOOK`, `INSTAGRAM`, `LINKEDIN`, `TIKTOK`, `X`, `YOUTUBE`, `THREADS`, `PINTEREST`, `GOOGLE_BUSINESS`). A provider with neither is not registered, so connecting it is refused cleanly. A provider with only one of the two stops startup. The redirect URI to register at each provider is `SOCIAL_OAUTH_REDIRECT_URI` (default `<APP_URL>/studio/accounts/callback`).

Error classes: 401 or the provider's invalid-token code maps to revoked, 429 or quota codes to rate_limited (with Retry-After or reset header), 4xx content errors to invalid_content, 5xx to transient. A timeout or dropped connection after the final create call is uncertain. Failures before it are transient (nothing exists yet). No provider here offers an idempotency lookup, so reconcile answers `unknown` (never `not_found`) unless a provider job id exists.

Verified so far for every provider below: request shapes and error mapping against the test double only. Not verified: everything against the live provider, app review, and real media limits.

- Facebook: Graph API v21.0, Pages only. Extra config none. Needs app review for `pages_manage_posts`, `pages_read_engagement`, `pages_messaging`, `read_insights`. Connect requires exactly one Page. Publishes text, photo(s), one video by URL. Metrics and comments read implemented.
- Instagram: Instagram API with Instagram Login, business and creator accounts. Needs `instagram_business_*` scopes approved. Single image or Reel per post (no carousel). Videos return pending and are published by reconcile once the container is FINISHED. Metrics and comments read implemented. Token is a 60-day token refreshed with itself.
- LinkedIn: Posts API (`Linkedin-Version 202411`), member profiles only. Needs the "Share on LinkedIn" product (`w_member_social`). Organization pages need Community Management access and an org picker (not built). Text, images (multi-image), video (multi-part upload). Refresh tokens exist only for approved partners.
- TikTok: Content Posting API, Direct Post by URL, video only. Needs `video.publish` approved and the media domain verified. Until the app is audited posts must be private: `SOCIAL_TIKTOK_PRIVACY_LEVEL` defaults to `SELF_ONLY`. Publish returns pending, reconcile reads the status endpoint.
- X: API v2, OAuth 2.0 PKCE with rotating refresh tokens. Needs a paid API tier with write access (402 is mapped to rate_limited). Text, up to 4 images, one video (chunked, bounded processing wait). Metrics read implemented.
- YouTube: Data API v3 resumable upload, video only. The API project must pass the audit, otherwise uploads are locked private: `SOCIAL_YOUTUBE_PRIVACY_STATUS` defaults to `private`. One upload costs 1600 quota units of the daily 10000. The first line of the text is the title. Metrics and comments read implemented.
- Threads: Threads API, text, one image or video. Media posts return pending and are published by reconcile. Needs `threads_content_publish` approved. Metrics read implemented.
- Pinterest: API v5, one image or video pin to the account's single board. New apps have Trial access, which only works on the sandbox: set `SOCIAL_PINTEREST_BASE_URL=https://api-sandbox.pinterest.com/v5`. Video pins also need `SOCIAL_PINTEREST_VIDEO_COVER_URL`. Pinterest has no revoke endpoint, so disconnect is local. Metrics read implemented.
- Google Business Profile: local posts (text, optional photo) on the single location of the Google account. Requires an approved Business Profile API project. `SOCIAL_GOOGLE_BUSINESS_LANGUAGE_CODE` sets the post language (default `en`).

Common optional settings for every provider: `SOCIAL_<PROVIDER>_MAX_MEDIA_BYTES` (default 1 GiB) and `SOCIAL_<PROVIDER>_UPLOAD_TIMEOUT_MS` (default 10 minutes per upload call; ordinary calls use 15 s). Large videos are streamed (never fully buffered) for YouTube, LinkedIn, TikTok and X. Pinterest video and all images are buffered in memory.

API versions are configurable: `SOCIAL_FACEBOOK_API_VERSION` and `SOCIAL_INSTAGRAM_API_VERSION` (default `v24.0`), `SOCIAL_THREADS_API_VERSION` (`v1.0`), `SOCIAL_LINKEDIN_API_VERSION` (monthly `YYYYMM`, default `202601`; LinkedIn drops versions after about a year). Check these defaults at activation time, they were not checked against the live providers.

Target selection: a grant must cover exactly one Facebook Page, Google Business account and location, or Pinterest board (or set `SOCIAL_PINTEREST_BOARD_ID`). Otherwise connect fails with `target_selection_required`. The full picker UI is out of scope.

TikTok: the file is uploaded in 10 MB chunks (FILE_UPLOAD) by default. `PULL_FROM_URL` is used only when the media URL starts with `SOCIAL_TIKTOK_VERIFIED_URL_PREFIX` (a URL prefix verified with TikTok). YouTube: `SOCIAL_YOUTUBE_UPLOAD_CHUNK_BYTES` sets the resumable chunk size (default 8 MiB, multiple of 256 KiB); after a failed chunk the upload session is queried before the result is called uncertain.

A 5xx after the create call is always `uncertain`, never retried blindly. When an Instagram or Threads container is found already published, reconcile matches the post in the recent `/me/media` (`/me/threads`) list by exact sent text inside a window of 1 minute before to 1 hour after the attempt (`SOCIAL_INSTAGRAM_RECONCILE_WINDOW_MS`, same for Threads). The caller (3.6) must pass the sent text: time alone never links, so a hand-made post is never claimed. Exactly one match gives the real media id. Zero or several matches return published without an id and the attempt is marked `metrics_link_pending`: the id is never guessed.

In-memory (buffered) media is capped separately by `SOCIAL_<PROVIDER>_MAX_BUFFERED_BYTES` (default 100 MiB): images and Pinterest video.

Known gaps, deliberately left for the live-check phase: LinkedIn organization publishing, Instagram carousels, direct messages for every provider except where the table below says so, reply-from-PLAN (the inbox is read and triage only), webhooks (R9).

### Analytics and community inbox per provider (fix wave 2, readiness only)

Every provider adapter reads metrics and conversation events. All of it is written against the providers' public documentation and tested against the local test double only; every capability stays `not_verified` (never `verified`) until the owner runs the live check, and an unverified or unsupported capability is never called by the worker. What each adapter reads:

- LinkedIn: organization share statistics (impressions, reach, clicks, likes, comments, shares) and comments on the page's recent posts. Needs the Community Management product and `SOCIAL_LINKEDIN_COMMUNITY_MANAGEMENT=true` (adds `r_organization_social` and `r_organization_admin` to the requested scopes). A plain member profile has no analytics API: the read is reported as unsupported, never as empty.
- TikTok: video statistics from the Display API (`video.list`: views, likes, comments, shares). Comments come from the Business API (`business-api.tiktok.com`, override with `SOCIAL_TIKTOK_BUSINESS_API_URL`) and need an approved Business Account; a Creator connection is reported as unsupported.
- Google Business Profile: local post insights (`localPosts:reportInsights`) and customer reviews as the inbox (kind comment; a review without text shows its star rating). Needs the approved Business Profile API project.
- X: posts that mention the account (kind mention). Direct messages need `dm.read` and are not offered. Needs the paid API tier with read access.
- Threads: replies to the account's recent threads (needs `threads_read_replies`).
- Pinterest: comments on recent pins. Pinterest has not published a public comments endpoint for API v5; the adapter targets the partner shape (`GET /pins/{id}/comments`) and reports a 403 or 404 as unsupported. Confirm the access with Pinterest before activating; there is no messaging API.
- Facebook, Instagram, YouTube: unchanged (metrics and comments).

The worker polls the inbox every `INBOX_SCAN_INTERVAL_MS` (default 60 s) per due account, each account at most every `INBOX_PULL_INTERVAL_SECONDS` (default 300), reading up to `INBOX_MAX_PAGES` pages (default 5) and storing each provider event once. The inbox is behind the `studio.inbox` feature flag (default off, enable it in `/admin/settings`); an organization with it off is not polled. Activation: register each app, request the scopes above, connect an account, run the live check for that account type and flip the capability to `verified` in `packages/social-connectors/src/capabilities.ts`.

### Competitor tracking (fix wave 2, readiness only)

A brand can follow public accounts of other organizations (`/studio/competitors`, permission `social.manage_brand` to follow, `social.read` to view). The worker (`CompetitorTracker`) reads the public follower and media counts and the average likes and comments per post through a connected account of the same organization (the brand's own account first), and stores each reading as a snapshot, so the screen can show the change since the reading before. Nothing is ever sent to the followed account.

- Instagram (business and creator accounts): Business Discovery (`business_discovery.username(...)` on the connected account's Instagram user). Works only for business or creator targets.
- X: `GET /2/users/by/username/:handle` with `public_metrics`. Needs the API tier that allows user lookup.
- YouTube: `channels.list?forHandle=`. A channel that hides its subscriber count is stored with no follower figure.
- Not offered, with the reason shown in the screen: Facebook (Page Public Content Access needs Meta review; no API for profiles), LinkedIn, TikTok, Threads, Pinterest and Google Business (no public API to read another account).

All three readers are tested against the local test double only and stay `not_verified` in `COMPETITOR_SUPPORT` (`packages/social-connectors/src/capabilities.ts`); the worker skips a competitor whose provider is not verified and the screen says so. Settings: `COMPETITORS_SCAN_INTERVAL_MS` (60 s), `COMPETITORS_CHECK_INTERVAL_SECONDS` (21600, one reading per competitor every six hours) and `COMPETITORS_BATCH_SIZE` (20). Activation: connect an account of the provider, run the live check for the reader, flip its entry to `verified`.

## Observability and alert routes (task 4.7, R7)

Prepared in code: OpenTelemetry tracing (OTLP/HTTP, no-op unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set), pino JSON logs with correlation id, trace id and redaction (tokens, secrets, authorization, cookies), Prometheus metrics on the API (`GET /metrics`) and the worker health port (`GET /metrics`), plus `infrastructure/monitoring/` (Prometheus scrape config, alert rules with `promtool` unit tests, Alertmanager, Grafana dashboards). Locally: `docker compose -f infrastructure/docker-compose.dev.yml --profile monitoring up`, set `METRICS_TOKEN=dev-metrics-token` for the API and the worker; Grafana on :3300, Prometheus on :9090, alerts land in Mailpit.

Activation (owner provides alert channels): set a strong `METRICS_TOKEN` on the API and worker, put the same value in the Prometheus `credentials_file`, point `OTEL_EXPORTER_OTLP_ENDPOINT` at a collector if traces are wanted, then replace the `mailpit` receiver in `infrastructure/monitoring/alertmanager/alertmanager.yml` with the real e-mail/chat/pager receiver and send a test alert (`amtool alert add`). The endpoint is token-protected and must additionally stay off the public reverse-proxy routes. `plan_backup_last_success_timestamp_seconds` comes from the backup job's textfile (`backup_last_success.prom`) through node-exporter. Status stays READY-PENDING until a real alert reaches a real channel.

## AI gateway (task 4.3, R4)

`@plan/ai-sdk` is provider independent: every provider speaks the OpenAI-compatible API (`/chat/completions`, `/embeddings`), so a hosted API, LiteLLM, vLLM or Ollama plugs in by configuration. Embeddings are fixed at 768 dimensions (pgvector `vector(768)`); a provider whose embedding model returns another size is refused as a malformed answer.

Providers are configured by environment (all optional):

- `AI_OPENAI_BASE_URL` (+ `AI_OPENAI_API_KEY`, `AI_OPENAI_CHAT_MODELS` comma separated, first is the default, `AI_OPENAI_EMBEDDING_MODEL`, `AI_OPENAI_PRICE_PER_1K_TOKENS_MICROS`): provider id `openai-compatible`. `AI_OPENAI_KIND=external` (default) marks it as a hosted provider: an API key is required and, in production, an `https` URL. `AI_OPENAI_KIND=local` is for a LiteLLM / vLLM inside the deployment boundary (no key needed).
- `AI_OLLAMA_URL` (+ `AI_OLLAMA_CHAT_MODELS`, default `llama3.2`, `AI_OLLAMA_EMBEDDING_MODEL`, default `nomic-embed-text`): provider id `ollama`, local. Dev: `docker compose -f infrastructure/docker-compose.dev.yml --profile ollama up -d ollama`, then pull the models.
- `AI_DEFAULT_PROVIDER`: the deployment default (otherwise the first local provider).
- `AI_TIMEOUT_MS` (30000), `AI_BREAKER_FAILURE_THRESHOLD` (5), `AI_BREAKER_COOLDOWN_MS` (30000): per-request timeout and per-provider circuit breaker. A timeout, 5xx, rate limit, network error or malformed answer (including a tool call to an unknown tool or with non-JSON arguments) is answered with HTTP 503 `AI_UNAVAILABLE`; callers degrade gracefully.

Test doubles: `AI_MOCK_URL` (the `mock-llm` compose service, scriptable through `POST /__control/script` with outcomes `ok`, `timeout`, `server_error`, `rate_limit`, `tool_call`, `malformed_tool_call`) or `AI_MOCK_INPROCESS=true`. Outside production, with no provider configured, the in-process mock is used. Both mocks, and the mock server itself, refuse `NODE_ENV=production` unless `AI_MOCK_ALLOW_PRODUCTION=true`. Production with no provider configured runs with AI unavailable, never with a mock.

Tenant policy (`GET/PUT /api/v1/ai/policy`, permission `ai.manage_policy`, organization level, Owner by default): allowed providers and models, external providers allowed, default provider and model, monthly token and cost budgets (UTC calendar month; HTTP 429 `AI_BUDGET_EXCEEDED`), retention days for prompts and outputs (default 30, 0 = never stored), redaction of e-mails, phone numbers and secrets plus up to 20 tenant patterns (bounded, no nested quantifiers or backreferences). Redaction runs before any text leaves the process. A hosted (`external`) provider is used only when the `ai.external_providers` feature flag is on AND the policy allows external providers AND lists that provider; otherwise HTTP 403 `AI_POLICY_DENIED`. The `ai` feature flag off answers 404 `FEATURE_DISABLED`. `GET /api/v1/ai/usage` lists the ledger (metadata only, never prompt text) and the month-to-date spend.

Audit: every request writes an `ai.request` audit row (provider, model, actor, purpose, permitted action, outcome, token counts, correlation id; never prompts, outputs or keys) linked from the `ai_usage` ledger; every refusal writes `ai.denied`. Both are visible in the audit log. The worker purges stored prompts and outputs past each tenant's retention (`AI_RETENTION_INTERVAL_MS`, default hourly) and closes reservations left pending by a crashed process (`AI_RETENTION_PENDING_SECONDS`, default 900).

Activation (R4): set `AI_OPENAI_BASE_URL`, `AI_OPENAI_API_KEY` and `AI_OPENAI_CHAT_MODELS` (and `AI_OPENAI_EMBEDDING_MODEL` if the provider has a 768-d embedding model), restart the API, turn the `ai.external_providers` flag on for the tenant, allow external providers and list `openai-compatible` in its AI policy, then run the AI smoke check (one completion and one embedding through the gateway, then confirm the `ai.request` audit rows). Verified so far: request shapes and error mapping against the mock LLM only; nothing against a live provider.

Postgres image: pgvector needs `pgvector/pgvector:0.8.7-pg16` (dev compose, CI, Testcontainers). The extension is created by the superuser bootstrap. Upgrading an existing database: switch the image, run `CREATE EXTENSION vector;` as a superuser, then migrate (the migration stops with a clear message otherwise). The AI retrieval (task 4.4) uses iterative HNSW scans, which need pgvector 0.8 or later; the image is pinned to an exact tag. A database created on an older image keeps its old extension version after the image is switched: run `ALTER EXTENSION vector UPDATE;` as a superuser (the extension owner), then check `SELECT extversion FROM pg_extension WHERE extname = 'vector'`. Until then retrieval still works, using exact scans only.

## Workflow automation (task 4.1)

Code path: `apps/api/src/modules/automation` (engine, actions, outbound client), `apps/api/src/modules/webhooks` (inbound receiver), `apps/worker/src/automation` (schedule timers). Feature flag `automation`.

Activation settings:

- `AUTOMATION_SECRET_KEYS`: keyring that seals inbound hook secrets and outbound destination secrets (same format as the social connectors keyring). Required in production: without it, creating hooks or destinations and receiving webhooks returns 503. Outside production a fixed development key is used.
- `AUTOMATION_RUNNER` (`off` disables) and `AUTOMATION_RUNNER_INTERVAL_MS`: the API process polls due runs. The runner is off under `NODE_ENV=test`; tests drive it directly.
- `AUTOMATION_TIMERS_INTERVAL_MS` (default 30000) and `AUTOMATION_TIMERS_BATCH_SIZE`: the worker job that fires schedule and one-time triggers (5-field cron, UTC, at least 5 minutes apart).
- `RECURRING_TASKS_INTERVAL_MS` (default 30000), `RECURRING_TASKS_BATCH_SIZE`, `RECURRING_TASKS_MAX_PER_TEMPLATE` and `RECURRING_TASKS_CATCH_UP_MS` (default 7 days): the worker job that creates the tasks of recurring task templates. An occurrence missed for longer than the catch-up window is recorded as skipped instead of created late.
- `AUTOMATION_OUTBOUND_ALLOW_PRIVATE=1`: lets outbound HTTP reach private or loopback addresses, for local test doubles only. It refuses to start in production unless `AUTOMATION_OUTBOUND_ALLOW_PRIVATE_IN_PRODUCTION=I_UNDERSTAND` is also set (a test proves the refusal).

Inbound webhooks: `POST /api/v1/webhooks/automation/:hookId`, signed with `x-plan-signature: v1=<hex HMAC-SHA256 of "<timestamp>.<delivery id>.<raw body>">`, `x-plan-timestamp` (300 s tolerance) and `x-plan-delivery` (receipt id, signed, duplicates are accepted once). Answers 202. A request that is not signed with the hook's own secret gets the same 404 as an unknown hook. `WEBHOOK_RATE_LIMIT_PER_MINUTE` (default 300) limits requests per client address. Outbound requests use the same scheme. Provider webhooks (`/api/v1/webhooks/:provider`, R9) answer 404 until a provider is activated. Engine rules: docs/workflows.md.

Outbound HTTP goes only to destinations approved by `integration.manage`: https, no credentials in the URL, every resolved address checked against private ranges, no redirects, 10 s timeout, 64 KB request and response caps, requests signed with the destination secret using the same header scheme.

## Search at scale (task 4.5, R-readiness)

`@plan/search` defines `SearchAdapter` (`index`, `delete`, `reconcile`, `query`). Every `query` takes a mandatory organization id and a visibility filter (department read reach, manage reach, the caller's membership) built from the caller's live principal, never stored in the index. Two adapters pass the same contract suite: PostgreSQL full-text search (default; the `knowledge_documents.search_vector` column is the index, so nothing to maintain) and Meilisearch (one index per tenant named `kb_<organization id without dashes>`, every document also carries a filterable `organization_id`).

The knowledge search endpoint asks the adapter for candidates and then re-checks each one against the database row and the per-record permission rule before returning it, so a stale or corrupt index can never leak a title. Meilisearch answers only when `MEILISEARCH_URL` is configured AND the tenant flag `search.meilisearch` is on; if the index is missing or Meilisearch is down the endpoint falls back to PostgreSQL.

Worker: with `MEILISEARCH_URL` set, a `search-index` consumer handles `knowledge.document.*` events (re-sync that one row from its current database state; a missing row is a delete) and member / grant / role / department change events (reconcile the whole tenant index). Only tenants with the flag on are indexed. Handlers are idempotent: duplicate, reordered or replayed events converge on the database state. A newly created index is backfilled in full by the first event of that tenant, and turning the flag on emits `tenant.feature_flags.updated`, which enqueues the full backfill at once (PostgreSQL answers until it completes). Several handlers may share an event type (the registry fans out; each handler's success is remembered per event so a retry re-runs only the failed ones).

Readiness: a tenant's index is used only while its per-tenant ready marker (index `kb_<org>_ready`) exists; the marker is created only after a complete build succeeded and removed when the flag is switched on again, so PostgreSQL answers during every (re)build and any worker that finds the marker missing resumes the full backfill (concurrent builds are idempotent). Keys: the worker needs an admin key (`MEILISEARCH_API_KEY`); the API should use a search-only key (`MEILISEARCH_SEARCH_KEY`, action `search`, indexes `kb_*`), falling back to the admin key when unset.

Activation: start Meilisearch (`docker compose -f infrastructure/docker-compose.dev.yml --profile meilisearch up -d meilisearch`, or a managed instance), set `MEILISEARCH_URL` and `MEILISEARCH_API_KEY` (mandatory in production) for the API and worker, restart both, turn the `search.meilisearch` flag on for the tenant, the backfill starts by itself; confirm a search for a known title. Verified so far: contract, reindex and cross-tenant tests against a Meilisearch service container in CI; no production-scale or live-hosted run.

## One OS (content plan)

One OS publishes the posts of the content plan. Plane is the client; it calls One OS and One OS never calls Plane. Code: `apps/api/src/modules/content-plan/one-os.*`, shapes: `packages/validation/src/content-plan/one-os.ts`, a stand-in for tests: `scripts/one-os-mock.mjs`.

- **Turning it on.** Set `ONE_OS_API_URL` (https) on the API. Without it no screen shows the link and the write routes answer 503. An admin (`integration.manage`) then pastes a key in Admin, Integrations; `GET /v1/me` must accept it before it is stored, sealed with `SOCIAL_TOKEN_ENCRYPTION_KEYS`. One key per organization, one workspace per key.
- **Calls.** `Authorization: Bearer <key>`, JSON, 10 seconds, no redirects, answers up to 2 MB.
  - `GET /v1/me` -> `{workspace: {id, name}}`
  - `POST /v1/posts` with `external_id` (the id of the post in Plane): the same `external_id` again returns the existing post, never a second one
  - `PATCH /v1/posts/{id}` with the same body, `DELETE /v1/posts/{id}` (404 counts as done, 409 when it is already published)
  - `GET /v1/posts?updated_since=<instant>&limit=100&cursor=<next_cursor>` -> `{items, next_cursor}`, oldest change first, deleted posts included with status `deleted`
- **A post sent:** `external_id, planned_date, scheduled_at (UTC or null), type, title, text, hashtags, image_description, design_url, channels: [{channel, text or null}]`. `text: null` means the shared text.
- **A post received:** `id, external_id, url, status (draft, scheduled, publishing, published, failed, deleted), scheduled_at, design_url, updated_at, channels: [{channel, status (pending, published, failed), url, error, published_at, views, engagement}]`. Unknown fields are ignored; an item that is not understood is skipped and logged.
- **Errors:** 401/403 the key, 404/410 no such post, 429 busy, other 4xx this post is refused (`{error: {code, message}}`, the message is shown to the person), 5xx or no answer: try later.
- **Reading back.** Every `ONE_OS_SYNC_SECONDS` (300) per organization, claimed in the database, so several API instances do not read twice. What is published stays published; a link or number One OS leaves out is kept; a new time is taken over unless the post was changed in Plane and not sent yet.

## Admin integrations screen (task 4.6b)

`/admin/integrations` (needs `integration.manage`) shows the real readiness of each integration from `GET /settings/integrations`, which only reads the process environment and the organization's feature flags. It never calls a provider, so `configured` means "credentials present", not "verified live". States: `active` (built in and serving), `configured`, `test_mode` (a local double: loopback or a bare compose host name, a local backup path, the mock social provider or mock AI provider) and `not_configured`.

Secrets are never returned: only booleans, counts and enumerations are copied out (never a host name, URL, key, token, password or path; for endpoints only whether TLS is on). The named owner of each integration (spec p.16) comes from `INTEGRATION_OWNER_<ID>` (`EMAIL`, `SOCIAL`, `AI_GATEWAY`, `SEARCH`, `WEBHOOKS`, `STORAGE`, `MONITORING`, `BACKUP`), a name or role of at most 80 characters. It is shown as "Not assigned" when unset. Secrets are changed in the environment, never from the UI.

`/admin/settings` (needs `settings.manage`, and `ai.manage_policy` for the AI policy card) edits the organization settings, the feature flags (each change confirmed) and the AI policy. The digest hour and guest-invitation settings are stored only: nothing enforces them yet, and the screen says so.

## Backup destination and recovery (task 4.11, R6)

Prepared in code: `infrastructure/backup/backup.sh` and `restore.sh` (plus a runner image, `infrastructure/backup/Dockerfile`) back up the application database, the Keycloak database and the object storage bucket, encrypted with an age or GPG key file, checksummed, pruned after `BACKUP_RETENTION_DAYS`, and on success write `backup_last_success.prom` for node-exporter. The destination is a local directory or any S3-compatible bucket (`BACKUP_DESTINATION=s3://bucket/prefix`, `BACKUP_S3_*`). The CI job `recovery` runs the full drill on a GitHub-hosted runner against local doubles (a directory and a SeaweedFS bucket): backup, destroy every volume, restore, verify, pending jobs complete exactly once, and an upgrade from the previous release. Procedure and restore order: `infrastructure/backup/README.md`.

Activation (owner provides an offsite bucket and credentials): generate the key with `age-keygen`, store it in the secret store and offline (never next to the backups), set `BACKUP_DESTINATION`, `BACKUP_S3_ENDPOINT` (https), `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY`, `BACKUP_ENCRYPTION_KEY_FILE`, `BACKUP_RETENTION_DAYS`, the database URLs (a `BYPASSRLS` backup role) and the textfile directory, schedule the job daily, then run one restore drill into a scratch environment (`restore.sh --verify-only` first, then a full restore). RPO 24 h / RTO 2 h are proposed defaults pending owner decision (R8). Status stays READY-PENDING until a backup reaches the real offsite target and a restore from it passes.

## Security hardening (task 4.8a, R5)

Production identity activation adds MFA for privileged actions:

1. Import the realm (`infrastructure/keycloak/realm-plan.json`: OTP policy, `amr` mapper, `plan-platform-ops` role), then run `node infrastructure/keycloak/mfa-policy.mjs` against the production Keycloak to set the browser-flow step-up levels.
2. Set `MFA_ENFORCEMENT=enforce` on the API (review `MFA_PRIVILEGED_PERMISSIONS` / `MFA_PRIVILEGED_ROLES`; defaults in docs/security.md).
3. Live check: an owner without OTP is sent to `/mfa-required`, configures OTP, and the privileged action then succeeds.

Also set `INTERNAL_PROXY_SECRET` (shared with the reverse proxy), review the `RATE_LIMIT_*` defaults, set `TRUSTED_PROXY_HOPS` and `VALKEY_URL` for the web app (production refuses to start without them), and assign `plan-owner`, `plan-admin` or `plan-finance` in Keycloak to the people who must use a second factor. Existing owner roles receive `support_access.manage` in migration 20261214000600.

## AI features (task 4.4)

The assistant (`/ai`, API `/api/v1/ai/assist/*` and `/api/v1/ai/proposals/*`) uses only the AI gateway above: no extra
configuration. It is behind the `ai` feature flag and the `ai.use` permission.

- **Typed tools, allowlist.** Each use-case offers the model exactly one tool (JSON schema generated from zod). Calls
  to any other tool are rejected, audited (`ai.tool_rejected`) and never executed. Invalid output is `502 AI_OUTPUT_INVALID`.
- **Proposals.** Planning, decomposition, risks and content drafts return a proposal (`ai_proposals`: exact payload +
  SHA-256 hash + resource versions, 30 minute expiry). Applying is a separate call by the same person that must send the
  reviewed payload and hash (`422 AI_PROPOSAL_TAMPERED`), within the expiry (`409 AI_PROPOSAL_EXPIRED`), with the
  resources unchanged (`409 AI_PROPOSAL_STALE`); it executes through the task, risk and content services with the
  caller's permissions, and `ai.use` is checked again at the target project (organization for content). Every item is
  validated before anything is created (`422 AI_PROPOSAL_INVALID`); progress is saved after each created record, so a
  partial or interrupted apply (`409 AI_PROPOSAL_PARTIALLY_APPLIED`, or `failed` after a crash) lists the records that
  exist, and the screen shows them. Content is only ever created as a draft.
- **User data is never an instruction.** Task titles, descriptions, notes and documents are quoted in `<data>` blocks
  of the context turn; the instruction turn is the person's own prompt or a fixed sentence.
- **Retention of proposals.** The model output stored on a proposal (`payload`) follows the tenant's AI retention days
  (default 30, 0 = purge right away): once decided (applied, rejected, failed) or expired, the worker empties the
  payload and keeps the row (ids, hash, status, result, audit). The purge runs at the worker's next retention tick
  (`AI_RETENTION_INTERVAL_MS`, default hourly), so with retention 0 the output is gone within one interval.
- **Retrieval.** The worker marks changed documents, tasks and projects in `ai_index_queue` (it never reads their text
  or calls a model). The API embeds queued sources through the gateway when a knowledge question is asked (budget,
  redaction and audit apply) and searches `embeddings` (pgvector, cosine). The caller's access is part of the vector
  query itself: only organization-level knowledge, knowledge of departments where they hold `knowledge.read` and
  `ai.use`, and tasks and projects they can read where they hold `ai.use` are candidates, so restricted sources can
  neither outrank readable ones before the limit nor be detected (the answer carries no count of anything filtered).
  Every hit is then re-checked with the owning module (task participants, draft documents) before it reaches the model
  or the caller; if that drops hits, a larger round runs. Retrieved text is quoted as data.
- **Embeddings are derived tenant data.** A chunk lives with its source: re-indexed when the source changes, removed
  when it is deleted, and covered by the same row level security as the source (organization isolated, FORCE RLS).
  Cross-tenant isolation of `ai_proposals`, `embeddings` and `ai_index_queue` is tested at the database level.
- **Screen.** `/ai` is a conversation (reference design): capability chips with the project, task, brand or notes each
  one needs, answers with sources, an audit line (correlation id, model, redacted fields), and proposal cards with a "review and apply" dialog that
  shows the exact action, the permission it needs and its effects. `GET /api/v1/ai/proposals` returns the caller's own
  pending proposals so they survive a reload. When the gateway answers unavailable, over budget or policy denied, the
  page shows the unavailable state and links to the normal screens. The navigation entry shows for people with
  `ai.use` while the `ai` flag is on; people who manage the policy also see its summary beside the chat (it is edited in
  `/admin/settings`).
- **Report questions** go through the report service only; the model chooses a registered report type, never SQL.
- **Backfill.** Turning `ai` on for an organization queues every existing task, project and non-archived document
  (worker `ai-index` handler on `tenant.feature_flags.updated`, through `plan_ai_enqueue_sources`, idempotent); the
  4.4 migration did the same once for organizations that already had it on. Queued sources are embedded by the API a
  batch at a time as knowledge questions are asked, so a large backlog becomes retrievable progressively.
- **Search in a shared database.** Vector search uses pgvector iterative HNSW scans (`hnsw.iterative_scan`, pgvector
  0.8 or later) and falls back to an exact scan of the organization's own rows when the index returns too few, so a
  small organization next to a large one still gets its results.
- **Project filter.** A knowledge question limited to a project searches that project and its tasks only; knowledge
  documents are not tied to a project and are left out.
- **Activation with a real provider:** configure the gateway (above); nothing else changes.
