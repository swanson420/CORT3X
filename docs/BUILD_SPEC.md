# Cort3x build spec: what is needed

**Status:** proposed, 2026-12-24, written against commit `4af330c`.
**Update, 2026-12-24:** F2, F3, F4, F5, F7 and F8 are fixed. The text below describes the original defects; [ISSUES.md](../ISSUES.md) has current status and the steps needed before real use.
**Companion:** [CAPABILITIES_SPEC.md](CAPABILITIES_SPEC.md) covers what to add once this is done.

## The short version

Cort3x has six modules that mostly pass their own tests, but nothing connects them. No agent action goes through them today, so nothing is actually guarded. The work is, in order:

1. **Fix** the defects that make current claims untrue (section 2).
2. **Connect** the modules behind one enforcement point that an agent's tool calls must pass through (section 3).
3. **Finish** the worker path that runs nodes (section 4).
4. **Ship** it so someone else can install and run it (section 5).

**v1 is done when** an agent connects to Cort3x over MCP, asks to run a pipeline whose upstream table has vanished from a live DataHub, is refused with the missing table named, and that refusal can be found and verified in the audit trail.

## 1. Where things stand

Every suite that could run here was run on 2026-12-24.

| Module | Tests | What it lacks |
|---|---|---|
| Context Workspace | 43/43 (Postgres 16) | One chain per database; `TRUNCATE` erases it |
| Clarification Gate | 5/5 | The judgment itself: `judge_ambiguity()` raises `NotImplementedError` |
| DataHub Lineage Guard | 8/8, fixtures only | Does not match DataHub's published MCP server |
| Accountability | all suites pass | Some edits and deletions go undetected |
| SCG core | 79/79 unit, 29/29 Postgres | No way to create or complete a node; no process to run |
| Security Infra | SQL 9/9 when run by hand; Rego and JSON Schema **not run** (no `opa` or `ajv` here) | Its documented check script does not work |
| Telemetry Harness | 34/34 | Checksum and signature checks are stubs |
| Evidence Layer | 52/52 | Runs mock modules only; unkeyed hash |
| UI | none | Hardcoded scenarios, no backend |

CI covers `cort3x-ts` only.

## 2. Phase 0: fix what is wrong now

"Reproduced" means the failure was triggered against this commit. "Read" means it was found by reading the code.

### F1. The lineage guard cannot work against real DataHub (P0)

Compared with the source of `mcp-server-datahub` 0.8.0 from PyPI. A live instance was not available, so confirm there as well.

| | Guard assumes | Server 0.8.0 has |
|---|---|---|
| Lineage arguments | `direction="upstream"`, `hops=1` | `upstream=True`, `max_hops=1` |
| Response | `upstream[].urn` | `upstreams.searchResults[].entity.urn` |
| Tag tool | `add_tag(urn, tag, note)` | `add_tags(tag_urns, entity_urns)`; no note, and the tag must already exist |
| Session | synchronous `call_tool` | the MCP Python client is async |

**Effect, reproduced:** given a response with the real top-level key and a missing dependency, the guard returns `QUARANTINE` (flag and continue), not `HALT`. Given an async session, it raises `TypeError`.

**Also handle:**
- **Paging.** Results are capped at 30 by default and can be cut further by a token budget. A naive diff would read the cut-off entries as removed and halt wrongly. Page through until `hasMore` is false. If a result is still truncated, treat it as ambiguous.
- **Empty results.** The server strips empty lists, so "no upstreams at all" arrives without `searchResults`. Use the reported total to tell this from a malformed response.

**Accept when:** recorded real responses replace the invented fixtures; tests cover a removed edge, an added edge, zero upstreams, more than 30 upstreams and a truncated result; and a live run against a DataHub quickstart halts correctly and writes a tag. Pin the supported server version.

### F2. The audit chain misses some tampering (P0)

Reproduced against `AccountabilityModule`. `verifyChain()` returned `valid: true` after each of these:

- Deleting the most recent actions
- Deleting every action
- Editing `action_notes`
- Changing a session's `engineer_id`

**Build:** include `action_notes` in the row hash; chain session creation and outcome changes as events; keep a signed head (sequence, hash, count) and check it. A head stored beside the database can be rolled back with it, so also support exporting it elsewhere. Version the hash format so existing rows still verify.

**Accept when:** all four cases fail verification, with a test for each. For deletions, the test compares against an exported head.

### F3. The Context Workspace can be erased (P0)

Reproduced: `TRUNCATE context_nodes` succeeds and empties the "immutable" table. `security-infra` already blocks this with a trigger; do the same here, and run the app under a role without `TRUNCATE` or ownership. The test fixture relies on `TRUNCATE`, so it needs a new reset method, such as a fresh database per run.

### F4. `validate-all.sh` cannot pass (P0)

Reproduced:
- The README's path to it does not exist. The script is in `scripts/security-infra/`.
- From its real location it looks for `scripts/db/schema.sql`, which does not exist either.
- `schema.sql` and the policy, schema and fixture files are under extra `security-infra/` folders the script does not expect.

Flatten those folders to match the README, then run the script in CI.

### F5. A malformed URL escapes the HTTP error handler (P1)

Reproduced: `GET /threads/%E0%A4%A` makes `Router.dispatch()` throw `URIError`, although it is documented as never throwing. Return 400.

### F6. Stub security checks look real (P1)

Read:
- `ValidateChecksum()` always returns true.
- `VerifySignature()` accepts any non-zero bytes.
- The Evidence Layer chains with unkeyed FNV-1a, so anyone who can write the file can forge a valid chain. The code says so; the root README does not.

Either implement them (HMAC-SHA-256) or name them `Unsafe…Stub` and require a build flag. Do not describe them as protection until then.

### F7. CI covers one module of eight (P0)

GitHub ignores `context-workspace/.github/workflows/tests.yml` because it is in a subfolder. Add root workflows for the Python modules, the C++ modules (including ThreadSanitizer) and `validate-all.sh`. Fail when tests are skipped for lack of a database: without one, Context Workspace still reports success with 5 skipped.

### F8. Capabilities are loaded but never checked (P1)

Read, and noted in `GAPS.md`: any active tenant member can close or reopen any thread. Check a named capability for each operation.

**Build rule for every workflow:** `main` builds automatically on push; all other branches, including pull requests, build only when started by hand. A push to `main` runs only the workflows whose files changed, and any change under `.github/` runs all of them. Use these triggers:

```yaml
"on":
  push:
    branches: [main]
    paths:
      - "<module folder>/**"
      - ".github/**"
  workflow_dispatch:
```

A new shared folder outside the module folders must be added to the `paths` of every workflow that uses it.

Pull requests therefore show no result unless someone runs the build, so run it on the branch before merging.

## 3. Phase 1: connect the modules

### 3.1 One verdict

Each module has its own result words. Define one versioned JSON Schema, in `contracts/`, that everything returns:

```json
{
  "schemaVersion": "1",
  "requestId": "uuid",
  "guard": "lineage",
  "verdict": "CLEAR | FLAG | BOUNCE | HALT",
  "reasonCode": "UPSTREAM_REMOVED",
  "message": "1 expected upstream is missing",
  "question": null,
  "evidence": { "expected": [], "actual": [], "source": "datahub", "observedAt": "..." },
  "evidenceHash": "sha256",
  "durationMs": 41
}
```

| Verdict | Meaning | Lineage | Clarification | Harness |
|---|---|---|---|---|
| `CLEAR` | Proceed | `CLEAR` | `CLEAR` | pass |
| `FLAG` | Proceed, visibly marked | `QUARANTINE` | `FLAGGED_PROCEED` | advisory fail |
| `BOUNCE` | Do not proceed; answer the question | – | `BOUNCE_BACK` | – |
| `HALT` | Do not proceed | `HALT` | – | binding fail |

The worst verdict wins: `HALT` > `BOUNCE` > `FLAG` > `CLEAR`.

### 3.2 One pipeline

```
agent ──MCP──▶ Cort3x gateway ──(only if allowed)──▶ real tool
                    │
                    ├─ 1. policy         is this tool and target allowed?
                    ├─ 2. clarification  is the request clear enough?
                    ├─ 3. lineage        do its data dependencies still exist?
                    └─ record verdict ─▶ audit trail, before and after the call
```

Rules, most of them already proven in `harness.hpp`:
- Each guard has a timeout and is either **binding** or **advisory**.
- A binding guard that times out, throws or is misconfigured means `HALT`.
- If the intent record cannot be written, the action does not run.
- If the action runs but its result cannot be recorded, say so loudly and mark it unresolved. Never report it as clean.
- Verdicts apply to the exact arguments checked. If the arguments change, check again.

### 3.3 The gateway

An MCP server in `cort3x-ts` that lists the real tools, checks each call, and forwards only what is allowed. MCP comes first because any MCP client can use it without code changes.

**The limit to document:** this only guards calls that go through it. Tool credentials must be held by the gateway, not the agent, or the agent can go around.

Tools are matched to guards in a config file, and an unlisted tool is `HALT` by default:

```yaml
version: 1
defaults: { unlistedTool: halt }
tools:
  run_pipeline:
    guards:
      - { use: clarification, mode: binding, timeoutMs: 5000 }
      - { use: lineage, mode: binding, timeoutMs: 3000, entityFrom: args.dataset_urn }
```

### 3.4 Pieces each module still needs

| Piece | Requirement |
|---|---|
| **Clarification judgment** | Real model call through the existing `model-proxy`, structured output. Any failure counts as ambiguous, as the module already specifies. Needs a labelled test set of clear and unclear requests, with accuracy reported in both directions. |
| **Lineage baselines** | Nothing records what is *expected* today. Add capture, approve and update for a baseline per entity, with who approved it and when. No baseline means `FLAG`, never `CLEAR`. |
| **Unreachable DataHub** | Reported as an infrastructure fault, never as tampering, but still blocks when the guard is binding. |
| **Context Workspace scoping** | Add tenant and thread, and make the single-root and single-active indexes apply per thread. Take timestamps from the database. This changes the hash format, so do it before anyone has real data. |
| **Python modules** | One small local service exposing the clarification and lineage guards using the shared contract. Turn both into proper packages; the lineage guard currently relies on flat imports. |

### 3.5 Decisions to confirm

| # | Question | Recommendation |
|---|---|---|
| D1 | Which runtime owns the pipeline? | TypeScript. It already has the audit trail, model access and Postgres. Port the C++ harness's rules and keep its tests as the reference. |
| D2 | Are the C++ modules in v1? | No. Label them experimental. Nothing in v1 depends on consensus between telemetry nodes. |
| D3 | How many databases? | Keep SQLite for the audit trail in a single-machine install and Postgres for threads. Revisit for multi-machine use. |
| D4 | Which audit trail is authoritative? | `AccountabilityModule`. There are three hash-chained logs today; the others become internal details. |

## 4. Phase 2: finish the worker path

`GAPS.md` already describes this well. In order:

1. **Create nodes.** The engine and HTTP routes only handle threads. Nothing outside test code inserts a node.
2. **Complete and fail nodes, with fencing.** A claim gets a token that increases each time; a write with an old token is refused. Without this, a worker that lost its lease can overwrite its replacement. Add lease renewal for long runs.
3. **Retry limits.** An expired node is reclaimed with no cap, so one that crashes its worker repeats forever. Add an attempt count and a dead-letter state.
4. **Store outputs**, with usage and finish reason.
5. **Entry points:** `bootstrap.ts`, `workerLoop.ts` and an HTTP server with real authentication, body limits, `/healthz` and `/readyz`.
6. **Edges and lineage**, then **fan-in.** Only once something needs them.

The gateway in section 3 does not depend on this phase. If time is short, do section 3 first.

## 5. Phase 3: make it usable by others

- **One-command start.** A root `docker-compose.yml` with gateway, guards, Postgres and an optional sample DataHub.
- **A `cort3x` command:** `init`, `serve`, `baseline capture`, `verify`, `doctor`.
- **A migration runner.** SQL files are applied by hand today, and 004 is missing from the sequence.
- **UI on real data.** Read verdicts from an API. Keep the scenarios as a clearly labelled demo mode.
- **Metrics:** verdicts by guard, guard latency, timeouts and audit write failures.
- **Dependencies.** The provider SDKs are far behind: `@anthropic-ai/sdk` is `^0.32` (now 1.25), `openai` is `^4.70` (now 7.82), and `@google/generative-ai` has a successor, `@google/genai`. The adapter tests use the real SDK error classes, so upgrade one at a time.
- **Project files:** `SECURITY.md` with a threat model, `CONTRIBUTING.md`, a changelog, tagged releases, dependency and secret scanning.
- **README.** It still says live DataHub verification is in progress "before final submission". Update that, and mark each module as working, experimental or stub. The repo description, "Data hub hackathon", should say what the product does.

## 6. Order and size

Sizes are relative: S is one small change, M several related ones, L a multi-part piece.

| Step | Work | Size | Needs |
|---|---|---|---|
| 1 | F4 and F7: script and CI, so later fixes stay fixed | M | – |
| 2 | F2, F3, F5, F8 | M | 1 |
| 3 | F1: lineage guard against live DataHub | M | a DataHub instance |
| 4 | Verdict contract and pipeline | M | 1 |
| 5 | MCP gateway, policy config, audit on every call | L | 2, 4 |
| 6 | Lineage baselines and Python guard service | M | 3, 4 |
| 7 | Clarification judgment and its test set | M | 4 |
| 8 | Compose file, CLI, live UI, docs | L | 5, 6 |
| 9 | Worker path (section 4) | L | 2 |
| 10 | F6 and the C++ modules | M | D2 |

**First usable release: steps 1 to 6 plus the compose file and docs from step 8.** Step 7 can follow; until then, leave the clarification guard out of the config.

## 7. Acceptance tests for v1

1. The scenario at the top of this page runs in CI against a recorded DataHub, and passes by hand against a live one.
2. Stopping DataHub, a guard or the audit database each blocks a guarded action, with a distinct reason for each.
3. A blocked action makes zero calls to the real tool, checked by a counter on that tool.
4. Every case in F2 is detected.
5. A new user on a clean machine reaches their first blocked action using only the README.
6. Added delay per call is measured and published, with and without the lineage guard.

## 8. Out of scope for v1

Hosted service, billing, agent identity federation, Kubernetes admission at scale, telemetry consensus, fan-in, and undoing completed actions.
