-- The checklist role: who owns the pre-launch checklist (stage C1). Only widens the allowed values.
ALTER TABLE "org_role_defaults" DROP CONSTRAINT "org_role_defaults_role_known";
ALTER TABLE "org_role_defaults" ADD CONSTRAINT "org_role_defaults_role_known"
  CHECK ("role" IN ('project_owner', 'tech_lead', 'qa', 'marketing', 'management', 'checklist'));
ALTER TABLE "project_roles" DROP CONSTRAINT "project_roles_role_known";
ALTER TABLE "project_roles" ADD CONSTRAINT "project_roles_role_known"
  CHECK ("role" IN ('project_owner', 'tech_lead', 'qa', 'marketing', 'management', 'checklist'));
ALTER TABLE "project_stages" DROP CONSTRAINT "project_stages_owner_role_known";
ALTER TABLE "project_stages" ADD CONSTRAINT "project_stages_owner_role_known"
  CHECK ("owner_role" IN ('project_owner', 'tech_lead', 'qa', 'marketing', 'management', 'checklist'));
