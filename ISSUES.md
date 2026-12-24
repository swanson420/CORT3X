# Cort3x issues tracker

What works, what needs doing, and what has not been tested. **Last checked: 2026-12-24**, with the F2, F3, F4, F5, F7 and F8 fixes applied.

Details and acceptance tests are in the [build spec](docs/BUILD_SPEC.md) (F numbers and sections) and [capabilities spec](docs/CAPABILITIES_SPEC.md) (C numbers).

**The main gap:** the modules work separately, but nothing connects them, so no agent action is guarded yet.

## 1. What it can do now

Each of these was seen passing its tests on the date above, run locally rather than on GitHub.

| Module | Can do | Tests |
|---|---|---|
| Context Workspace | Store context as a hash-linked chain, refuse edits, deletes and truncation, handle competing writers | 49/49, Postgres 16 |
| Clarification Gate | Turn a clear/unclear judgment into proceed, flag or ask. The judgment itself is not built | 5/5 |
| DataHub Lineage Guard | Compare expected and actual dependencies in its **own made-up format**, and pick halt, flag or clear | 8/8, fixtures only |
| Accountability | Encrypt and log actions; detect edited or deleted actions and sessions (a full wipe only with an exported head); archive old sessions | all suites, including tampering |
| SCG: threads | Create, read, close and reopen threads, kept separate per tenant, each needing its own capability | part of 30/30, Postgres 16 |
| SCG: workers | Claim a queued node with a lease, build its prompt and pass it to a model adapter | part of 82/82 unit and 30/30 Postgres |
| Security Infra | Enforce database rules, reject bad data, and block unsafe Kubernetes timeout settings | SQL 9/9, policy 24/24, JSON Schema fixtures |
| Telemetry Harness | Track sequences, quarantine senders, take a median of reports, halt on a security failure | 34/34, plus the abort test, with and without ThreadSanitizer |
| Evidence Layer | Run checks in order with timeouts, stop on a binding failure, write a linked log | 52/52, mock modules, with and without ThreadSanitizer |
| UI | Show four scripted scenarios | none |

## 2. What needs to be done

Tick an item only when its acceptance test passes.

### Broken now

- [ ] **F1 (P0)** Lineage guard does not match DataHub's published MCP server, so a missing dependency is flagged instead of halted
- [ ] **F6 (P1)** Stub checks look real: telemetry checksum and signature checks, and the Evidence Layer's unkeyed hash

### Fixed, 2026-12-24

- [x] **F2** Tampering with actions, notes or sessions now fails the audit check
- [x] **F3** `TRUNCATE` on the context table is refused
- [x] **F4** `validate-all.sh` runs from its documented path and passes
- [x] **F5** Malformed URLs return 400
- [x] **F7** Every module with tests has a GitHub workflow, and a skipped Python test fails the build
- [x] **F8** Each thread operation needs its own capability

### Do before using these fixes for real

- [ ] **F2** Stop all writers, back up, then call `sealExistingData()` once on any existing audit database. Until then writes are refused, and an old-version writer afterwards breaks verification
- [ ] **F2** Save `exportHead()` on a schedule somewhere the app cannot write. Without it, a full wipe goes unnoticed
- [ ] **F3** Run `context-workspace/db/migrations/001_block_truncate.sql` on any existing database
- [ ] **F3** Move the app off `admin`, a superuser. `main.py` and `docker-compose.yml` still default to it
- [ ] **F8** Grant thread capabilities. Members without them now get 403 on every thread operation
- [ ] **F8** Check `node.execute` when the worker loop is built; nothing checks it yet

### Not built, needed for v1

- [ ] Shared verdict format for all modules (3.1)
- [ ] One pipeline that runs the guards and fails closed (3.2)
- [ ] MCP gateway that agent tool calls must pass through (3.3)
- [ ] Real clarity judgment, with a labelled test set (3.4)
- [ ] Lineage baselines: record and approve what is expected (3.4)
- [ ] Separate context chains per tenant and thread (3.4)
- [ ] Python guard service (3.4)
- [ ] One-command start, CLI, migration runner, and UI on real data (5)

### Not built, worker path

- [ ] Create nodes outside test code (4)
- [ ] Complete and fail nodes, and block workers whose lease has expired (4)
- [ ] Retry limit, stored outputs, worker loop and HTTP server (4)

### Housekeeping

- [ ] Upgrade the three model provider SDKs
- [ ] Add `SECURITY.md`, `CONTRIBUTING.md`, a changelog and releases
- [ ] Update the README's out-of-date DataHub status and the repo description

### Waiting on a decision

- [ ] **D1** Should TypeScript run the main pipeline? Assumed yes
- [ ] **D2** Should the C++ modules stay out of v1? Assumed yes

### Later

Ranked ideas are in the [capabilities spec](docs/CAPABILITIES_SPEC.md). First four: data preflight (C1), evidence receipts (C2), shadow mode (C3), approvals (C4).

## 3. What has not been tested

Move an item out of this list only after running it, and note the date and result.

| Not tested | Why | What it needs |
|---|---|---|
| Lineage guard against a live DataHub, including writing tags | No instance available; F1 comes from reading the server's source and running the guard on matching data | A DataHub quickstart, after F1 is fixed |
| Real calls to Anthropic, OpenAI or Gemini | Tests use fake clients | API keys and a small budget |
| Policy inside a real Kubernetes cluster | Never set up | A test cluster |
| UI in a browser | No automated tests, and not opened in this check | A Playwright test |
| `context-workspace/docker-compose.yml` | Postgres was run directly instead | Docker |
| HTTP routes behind a real server | Routes are tested in-process; no server exists | The entry point in section 4 |
| Modules working together | Nothing connects them | The pipeline in 3.2 |
| Speed or load, apart from the audit trail stress test | No benchmarks exist | The gateway, then a benchmark |
| The three new workflows (`python`, `cpp`, `security-infra`) on GitHub | Their steps passed locally, but GitHub runs them only after they reach `main` | Merge, then check all four workflows |
| Manual build button | Available for `cort3x-ts` now that it is on `main`, but not tried | Run it on a branch |

## Keeping this current

- Update this file in the same change that fixes, adds or tests something.
- "Can do" means a test was seen passing, not that the code exists.
- Passing with fakes or fixtures stays in section 3 until the real thing has been tried.
- Give new defects the next F number, and add detail to the build spec if they need it.
