export const packageName = '@plan/testing' as const;

export { startTestDatabase, TEST_DATABASE_ENV, type TestDatabase } from './database.js';
export {
  createFactories,
  sha256Hex,
  DEFAULT_TEST_ISSUER,
  type Factories,
  type UserHandle,
  type OrgOptions,
  type UserOptions,
  type MembershipOptions,
  type GrantScope,
  type GrantOptions,
  type InvitationOptions,
  type CreatedInvitation,
  type CustomRoleOptions,
} from './factories.js';
export {
  seedTwoOrgs,
  type OrgFixture,
  type TwoOrgsFixture,
  type SeedTwoOrgsOptions,
} from './seed-two-orgs.js';
export {
  createTestIssuer,
  DEFAULT_AUDIENCE,
  type TestIssuer,
  type TestIssuerOptions,
  type MintClaims,
  type MintOptions,
  type MintAlg,
} from './issuer.js';
export {
  createApiClient,
  ORG_HEADER,
  type ApiClient,
  type ApiClientOptions,
  type ActingClient,
  type ApiResponse,
  type AsOptions,
  type RequestOptions,
} from './api-client.js';
export {
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  expectNoCrossTenantRead,
  crossTenantMatrix,
  type MatrixResource,
  type MatrixActor,
  type MatrixCase,
  type MatrixExpectation,
} from './assertions.js';
