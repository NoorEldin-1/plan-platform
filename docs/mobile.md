# Mobile app integration

How a native mobile app (iOS / Android) signs in and talks to PLAN. The app uses the same REST API and the same
realtime socket as the web app; there is no mobile-only backend.

## Environments

| Environment | API base                                  | Identity provider (OIDC issuer)                     |
| ----------- | ----------------------------------------- | --------------------------------------------------- |
| Production  | `https://plane.autoaimagix.com/api/v1`    | `https://auth-plane.autoaimagix.com/realms/plan`    |
| Local stack | `http://localhost:4000/api/v1`            | `http://localhost:8080/realms/plan`                 |

The local stack is described in [installation.md](installation.md) and [testing.md](testing.md)
(`node scripts/e2e-stack.mjs` starts every service). Test accounts are given out separately, never in this repository.

## Sign-in (OIDC, authorization code + PKCE)

| Setting              | Value                                                                    |
| -------------------- | ------------------------------------------------------------------------ |
| Client id            | `plan-mobile` (public client: no client secret)                          |
| Flow                 | Authorization code with PKCE `S256` (password grant is disabled)         |
| Redirect URI         | `com.autoaimagix.plan:/oauth2redirect`                                    |
| Post-logout redirect | `com.autoaimagix.plan:/oauth2redirect`                                    |
| Scopes               | `openid profile email` (+ `offline_access` for a long-lived refresh token) |
| Discovery            | `<issuer>/.well-known/openid-configuration`                              |

- Use the platform's system browser through a standard library (AppAuth for iOS / Android, or
  `react-native-app-auth` / `flutter_appauth`). Never an embedded web view.
- Access tokens carry the `plan-api` audience; send them as `Authorization: Bearer <token>`. Refresh with the refresh
  token before expiry; a 401 means sign in again.
- Store tokens only in the Keychain / Android Keystore.
- Sign-up is invitation-only in production: people join through an invitation e-mail, then sign in.
- The sign-in pages already speak English and Arabic; pass `ui_locales=ar` (or `en`) on the authorization request.
- A different app id needs a different redirect URI: an operator runs
  `node infrastructure/keycloak/mobile-client.mjs --redirect <scheme>:/oauth2redirect` (see the file header).

## Calling the API

- Contract: [api/openapi.json](api/openapi.json) (OpenAPI 3.1, generated from the controllers; every operation lists
  the permission it needs). Generate a typed client from it.
- Organization: a user can belong to several organizations. `GET /me` and `GET /me/organizations` list them. Every
  other request names one with the header `X-Org-Id: <organization id>`; a missing header is 400, an organization the
  user is not an active member of is 403.
- Permissions: `GET /me` returns the permissions the user holds in the selected organization. Hide what they cannot
  do, but always handle 403: the API decides.
- Errors share one body: `{ "error": { "code", "message", "correlationId", "details"? } }`. 422 carries field errors
  in `details`. Quote `correlationId` in bug reports.
- Lists are cursor-paginated: pass `limit` and the `nextCursor` of the previous page as `cursor`.
- Updates that can conflict take `expectedUpdatedAt`; a 409 means reload and retry.
- Files: `POST /files/uploads` returns a short-lived upload URL, upload the bytes there, then
  `POST /files/{id}/complete`. Downloads come from `GET /files/{id}/download` (short-lived URL).
- Rate limits answer 429 with `Retry-After`.

## Realtime (Socket.IO)

- URL `https://plane.autoaimagix.com`, path `/realtime`, transports `websocket` then `polling`.
- Handshake: `auth: { token: <access token>, orgId: <organization id> }` (never in the URL). The socket belongs to that
  one organization and closes when the token expires: reconnect with a fresh token.
- Notifications for the user arrive without subscribing (`notification.created`).
- Events about one resource need `emit('subscribe', { type, id }, ack)`; the server checks read access, and
  `ack.ok === false` carries a code. `unsubscribe` takes the same body.
- Details: [architecture.md](architecture.md) ("Notifications and realtime").

## Not available yet

- Push notifications (APNs / FCM): there is no device registration in the API. The in-app notification list
  (`/notifications`) and the realtime socket work today.
- Offline mode: the API has no sync protocol; cache read-only data at most.
