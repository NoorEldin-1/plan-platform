-- A project may add its own stages to its procedure: logged like any other tailoring.
ALTER TABLE "tailoring_logs" DROP CONSTRAINT "tailoring_logs_action_known";
ALTER TABLE "tailoring_logs" ADD CONSTRAINT "tailoring_logs_action_known"
  CHECK ("action" IN ('merge', 'demote_poc', 'add_hybrid_track', 'reweight', 'add_stage'));
