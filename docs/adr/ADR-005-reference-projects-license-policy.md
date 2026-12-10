# ADR-005: Reference projects license policy

Status: Accepted (policy); project license itself pending (R8). Date: 2026-12-10.

## Context
The spec asks to evaluate Plane, OpenProject, Postiz, Mixpost, Activepieces, Chatwoot, and Docmost. Several are AGPL or GPL, or ship proprietary enterprise directories. See `docs/license-review.md`.

## Decision
- Reference only: study architecture, API boundaries, and UX; implement independently.
- Do not copy code, schemas, or assets from these projects unless the specific license is verified compatible with PLAN's license and the exception is recorded in a new ADR.
- Do not depend on them as embedded services without the same review.
- Licenses listed in the review are unverified; verify before any reuse.

## Consequences
Slightly more build effort in exchange for no copyleft or commercial-license entanglement. The PLAN distribution license must be decided (R8) before any exception is considered.
