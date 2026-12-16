# Project rules

## Keep the user guide current

The public user guide lives at `/guide` (`apps/web/src/app/guide/content.ts`, English and Arabic).

Any change a user can see must update the guide in the same PR: a new or removed page, a renamed
button or status, a new step in a flow, or a change to what a role may do. Use the exact button
labels from `apps/web/messages/{en,ar}.json`, add a direct link to the page, and bump
`GUIDE_UPDATED`. Pure refactors, tests and infrastructure changes do not need a guide update.

`apps/web/src/app/guide/guide.test.ts` fails when a sidebar page has no guide entry.
