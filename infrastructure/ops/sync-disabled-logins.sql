-- Second half of sync-disabled-logins.sh, run by psql in the application's database with the temporary table `logins`
-- (subject, enabled) filled and the variables issuer, max_new and dry_run set. Prints one line.
\set ON_ERROR_STOP on
BEGIN;
-- People created before their first sign-in have no login yet: their subject is their own id.
CREATE TEMP TABLE changes ON COMMIT DROP AS
SELECT u.id, l.subject IS NULL OR NOT l.enabled AS off
  FROM public.users u
  LEFT JOIN logins l ON l.subject = u.oidc_subject
 WHERE u.oidc_issuer = :'issuer'
   AND u.oidc_subject <> u.id::text
   AND (l.subject IS NULL OR NOT l.enabled) <> (u.disabled_at IS NOT NULL);
SELECT count(*) FILTER (WHERE off) AS off, count(*) FILTER (WHERE NOT off) AS back,
       count(*) FILTER (WHERE off) > :max_new AS refused
  FROM changes \gset
\if :refused
  \echo refused: :off logins would be disabled at once, the limit is :max_new
\elif :dry_run
  \echo dry run: :off to disable, :back to enable
\else
  UPDATE public.users u SET disabled_at = CASE WHEN c.off THEN now() END FROM changes c WHERE c.id = u.id;
  \echo done: :off disabled, :back enabled
\endif
COMMIT;
