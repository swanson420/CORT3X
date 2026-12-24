# Cort3x issues tracker

What works, what needs doing, and what has not been tested. **Last checked: 2026-12-24**, against code at `4af330c`.

Details and acceptance tests are in the [build spec](docs/BUILD_SPEC.md) (F numbers and sections) and [capabilities spec](docs/CAPABILITIES_SPEC.md) (C numbers).

**The main gap:** the modules work separately, but nothing connects them, so no agent action is guarded yet.

## 1. What it can do now

Each of these was seen passing its tests on the date above.

| Module | Can do | Tests |
|---|---|---|
| Context Workspace | Store context as a hash-linked chain, refuse edits and row deletes, handle competing writers | 43/43, Postgres 16 |
| Clarification Gate | Turn a clear/unclear judgment into proceed, flag or ask. The judgment itself is not built | 5/5 |
| DataHub Lineage Guard | Compare expected and actual dependencies in its **own made-up format**, and pick halt, flag or clear | 8/8, fixtures only |
| Accountability | Encrypt and log actions; detect edits to most fields and gaps in the middle of the log; archive old sessions | all suites |
| SCG: threads | Create, read, close and reopen threads, kept separate per tenant | part of 29/29, Postgres 16 |
| SCG: workers | Claim a queued node with a lease, build its prompt and pass it to a model adapter | part of 79/79 unit and 29/29 Postgres |
| Security Infra | Enforce database rules: no edits, deletes or truncation; bad data rejected | 9/9, run by hand |
| Telemetry Harness | Track sequences, quarantine senders, take a median of reports, halt on a security failure | 34/34, plus the abort test |
| Evidence Layer | Run checks in order with timeouts, stop on a binding failure, write a linked log | 52/52, mock modules |
| UI | Show four scripted scenarios | none |

## 2. What needs to be done

Tick an item only when its acceptance test passes.

### Broken now

- [ ] **F1 (P0)** Lineage guard does not match DataHub's published MCP server, so a missing dependency is flagged instead of halted
- [ ] **F2 (P0)** Audit check still reports valid after the newest (or all) actions are deleted, or after `action_notes` or a session's engineer is changed
- [ ] **F3 (P0)** `TRUNCATE` wipes the "immutable" context table
- [ ] **F4 (P0)** `validate-all.sh` cannot pass: wrong path in the README and wrong paths inside it
- [ ] **F7 (P0)** Builds test only `cort3x-ts`; no other module is covered
- [ ] **F5 (P1)** A malformed URL such as `/threads/%E0%A4%A` escapes the HTTP error handler
- [ ] **F6 (P1)** Stub checks look real: telemetry checksum and signature checks, and the Evidence Layer's unkeyed hash
- [ ] **F8 (P1)** Any active tenant member can close or reopen any thread; capabilities are never checked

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
| Security policy (Rego) tests | `opa` not installed. The README's 24/24 was not re-checked | Install `opa` |
| JSON Schema fixtures | `ajv` not installed | Install `ajv` and `ajv-formats` |
| Policy inside a real Kubernetes cluster | Never set up | A test cluster |
| C++ under ThreadSanitizer | Not re-run in this check; the README claims a clean run | A build with `-fsanitize=thread` |
| UI in a browser | No automated tests, and not opened in this check | A Playwright test |
| `context-workspace/docker-compose.yml` | Postgres was run directly instead | Docker |
| HTTP routes behind a real server | Routes are tested in-process; no server exists | The entry point in section 4 |
| Modules working together | Nothing connects them | The pipeline in 3.2 |
| Speed or load, apart from the audit trail stress test | No benchmarks exist | The gateway, then a benchmark |
| Manual build button | GitHub offers it only once the workflow change is on `main` | Merge, then run it on a branch |

## Keeping this current

- Update this file in the same change that fixes, adds or tests something.
- "Can do" means a test was seen passing, not that the code exists.
- Passing with fakes or fixtures stays in section 3 until the real thing has been tried.
- Give new defects the next F number, and add detail to the build spec if they need it.
