"""F3: context_nodes cannot be truncated, and normal writes still work."""

from pathlib import Path

import psycopg2
import pytest
from psycopg2 import errors

from src.orchestration.state_orchestrator import StateTransitionOrchestrator
from src.persistence.context_persistence import ContextPersistence
from tests.conftest import run_sql

MIGRATION = Path(__file__).resolve().parents[1] / "db" / "migrations" / "001_block_truncate.sql"


def as_app(config):
    """Same connection, with the privileges of the application role."""
    return {**config, "options": "-c role=context_app"}


def row_count(config):
    with psycopg2.connect(**config) as conn, conn.cursor() as cur:
        cur.execute("SELECT count(*) FROM context_nodes")
        return cur.fetchone()[0]


@pytest.mark.parametrize("sql", [
    "TRUNCATE context_nodes",
    "TRUNCATE context_nodes CASCADE",
    "SET session_replication_role = replica; TRUNCATE context_nodes",
])
def test_privileged_truncate_is_blocked(db_config, last_node, sql):
    with pytest.raises(psycopg2.Error, match="cannot be truncated"):
        run_sql(db_config, sql)
    assert row_count(db_config) == 1


def test_app_role_has_no_truncate_privilege(db_config, last_node):
    # It can read, so the refusal below is about TRUNCATE, not a missing grant.
    assert row_count(as_app(db_config)) == 1
    with pytest.raises(errors.InsufficientPrivilege):
        run_sql(as_app(db_config), "TRUNCATE context_nodes")
    assert row_count(db_config) == 1


def test_app_role_can_still_append_and_archive(db_config):
    orchestrator = StateTransitionOrchestrator(ContextPersistence(as_app(db_config)))
    root = orchestrator.process_proposal({"data": "root"}, None)
    orchestrator.process_proposal({"data": "child"}, root)
    assert row_count(as_app(db_config)) == 2


def test_migration_guards_an_existing_database_and_reruns(db_config, last_node):
    # Put the database back into its pre-F3 state.
    run_sql(db_config, "DROP TRIGGER trg_block_truncate ON context_nodes;"
                       "DROP FUNCTION reject_context_nodes_truncate();"
                       "REVOKE ALL ON context_nodes FROM context_app")
    run_sql(db_config, MIGRATION.read_text())
    run_sql(db_config, MIGRATION.read_text())
    with pytest.raises(psycopg2.Error, match="cannot be truncated"):
        run_sql(db_config, "TRUNCATE context_nodes")
    with pytest.raises(errors.InsufficientPrivilege):
        run_sql(as_app(db_config), "TRUNCATE context_nodes")
    assert row_count(as_app(db_config)) == 1
