# Context Workspace

**Module 1 of Cort3x — guards against silent tampering with an agent's working memory.**

Context Workspace is a linear, append-only, cryptographically-linked state machine for an agent's working context. Every piece of context is built into a hash-chained, tamper-evident node structure — immutable once written. If anything is altered after the fact, the chain breaks and the system knows.

## Status

**49/49 tests passed** against live Postgres 16.

- Hash-chain integrity under concurrent writes
- Immutability enforcement (no updates/deletes after commit)
- Path-traversal and injection defenses on node keys
- Concurrency: multiple writers, serializable isolation, no lost updates
- Recompute-and-compare verification of stored claims against live state

## What it does

Every context node carries:
- Content hash
- Parent hash (previous node)
- Timestamp + sequence
- Optional signature

The workspace refuses to accept a node whose parent hash does not match the current tip, and refuses any mutation of an already-committed node. This is the foundation the other modules lean on when they need durable, auditable working memory.

## Running the tests

```bash
# Requires a live Postgres 16 server. Each database test creates and drops
# its own database, so the role needs CREATEDB and CREATEROLE.
pytest tests/ -v
```

The 49 tests include database tests against real Postgres, not mocks. Concurrency tests use multiple sessions and explicit locking scenarios.

## Database roles

| Task | Role |
|---|---|
| Apply `db/schema.sql` or a migration | table owner or superuser, with CREATEROLE |
| Run the application | a login that is only a member of `context_app` |

```sql
CREATE ROLE context_service LOGIN IN ROLE context_app;  -- then set its password with \password
```

Then point `POSTGRES_USER` at that login. `TRUNCATE` is blocked twice: by a trigger (every role) and by privilege (`context_app` has none). The owner or a superuser can still disable the trigger or drop the table.

Existing databases: apply `db/migrations/001_block_truncate.sql`.

## Design notes

- Fail toward visibility: a broken chain is a hard error, not a silent recovery.
- Storage is Postgres-backed for durability and concurrent access; the logical model is a pure hash chain independent of the storage engine.
- This module is intentionally decoupled from the clarification gate and DataHub lineage guard so each can be verified in isolation before wiring.
