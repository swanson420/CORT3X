-- F3: block TRUNCATE on context_nodes. For databases created before this
-- change; fresh installs get the same objects from db/schema.sql.
-- Run as the table owner or a superuser (needs CREATEROLE). Safe to re-run.
--   psql -v ON_ERROR_STOP=1 -d context_db -f db/migrations/001_block_truncate.sql
BEGIN;
-- Layer 1: statement trigger. Row triggers never fire on TRUNCATE. This also
-- stops the owner and superusers; ENABLE ALWAYS keeps it firing under
-- session_replication_role = replica.
CREATE OR REPLACE FUNCTION reject_context_nodes_truncate() RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Immutability Violation: context_nodes cannot be truncated.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_block_truncate ON context_nodes;
CREATE TRIGGER trg_block_truncate
    BEFORE TRUNCATE ON context_nodes
    FOR EACH STATEMENT EXECUTE FUNCTION reject_context_nodes_truncate();
ALTER TABLE context_nodes ENABLE ALWAYS TRIGGER trg_block_truncate;

-- Layer 2: least privilege. The application should log in as a member of
-- context_app, never as the owner or a superuser.
DO $$
BEGIN
    CREATE ROLE context_app NOLOGIN;
EXCEPTION
    WHEN duplicate_object OR unique_violation THEN NULL;
END $$;

REVOKE ALL ON context_nodes FROM PUBLIC, context_app;
GRANT USAGE ON SCHEMA public TO context_app;
GRANT SELECT, INSERT ON context_nodes TO context_app;
GRANT UPDATE (status) ON context_nodes TO context_app;
COMMIT;
