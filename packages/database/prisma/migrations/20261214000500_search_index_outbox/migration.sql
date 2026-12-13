-- Task 4.5: the worker's search index consumer re-reads knowledge documents (under the tenant's RLS policy) to
-- rebuild or refresh a tenant's search index. Read-only: the worker never writes documents.
GRANT SELECT ON "knowledge_documents" TO plan_worker;
