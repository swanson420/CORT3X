"""
tests/conftest.py
"""

import os
import uuid
from pathlib import Path

import pytest
import psycopg2

from src.persistence.context_persistence import ContextPersistence
from src.orchestration.state_orchestrator import StateTransitionOrchestrator


SCHEMA_SQL = Path(__file__).resolve().parents[1] / "db" / "schema.sql"


def run_sql(config, sql):
    conn = psycopg2.connect(**config)
    conn.autocommit = True  # CREATE/DROP DATABASE cannot run in a transaction
    try:
        with conn.cursor() as cur:
            cur.execute(sql)
    finally:
        conn.close()


@pytest.fixture
def db_config():
    """A throwaway database per test, built from db/schema.sql.

    context_nodes cannot be truncated or deleted from, so the reset is a new
    database. The guards are never disabled. The connecting role needs
    CREATEDB and CREATEROLE.
    """
    server = {
        "dbname": os.environ.get("POSTGRES_DB", "context_db"),
        "user": os.environ.get("POSTGRES_USER", "admin"),
        "password": os.environ.get("POSTGRES_PASSWORD", ""),
        "host": os.environ.get("POSTGRES_HOST", "localhost"),
        "port": os.environ.get("POSTGRES_PORT", "5432"),
    }
    name = f"cw_test_{uuid.uuid4().hex}"
    try:
        run_sql(server, f"CREATE DATABASE {name}")
    except psycopg2.OperationalError as exc:
        pytest.skip(f"No reachable Postgres instance for db_config: {exc}")

    config = {**server, "dbname": name}
    try:
        run_sql(config, SCHEMA_SQL.read_text())
        yield config
    finally:
        run_sql(server, f"DROP DATABASE {name} WITH (FORCE)")


@pytest.fixture
def last_node(db_config):
    persistence = ContextPersistence(db_config)
    orchestrator = StateTransitionOrchestrator(persistence)
    return orchestrator.process_proposal({"data": "root"}, None)
