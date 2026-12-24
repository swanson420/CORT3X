# Cort3x capabilities spec: what could make it more valuable

**Status:** proposed, 2026-12-24. Options, not commitments.
**Depends on:** [BUILD_SPEC.md](BUILD_SPEC.md). Almost everything here needs its gateway and verdict contract first.

## The short version

General-purpose agent guardrails are already crowded and free. Cort3x's opening is narrower: **stop an agent from acting on data that has changed, and prove why.** Build in this order:

1. **Data preflight:** check schema, freshness and quality as well as lineage.
2. **Evidence receipts:** a signed, portable proof of each decision.
3. **Shadow mode:** see what would have been blocked before turning blocking on.
4. **Approvals:** let a person clear a halt without switching the guard off.

## 1. The market this lands in

**The need looks real, though most figures come from vendors.**
- In Gravitee's survey of 919 people, 88% reported agent security incidents in the past year and [only 21% have runtime visibility](https://techcrunch.com/sponsor/gravitee/ai-agents-just-doubled-inside-the-enterprise-confidence-rose-faster-than-control-did/) into what agents do. That article is sponsored.
- IDC says [35% of security leaders cannot shut down a rogue agent](https://www.idc.com/resource-center/blog/the-audit-trail-that-doesnt-exist/).

**The general product already exists.**
- Microsoft's MIT-licensed [Agent Governance Toolkit](https://opensource.microsoft.com/blog/2026/04/02/introducing-the-agent-governance-toolkit/) checks actions before they run, accepts YAML, Rego or Cedar rules, and keeps tamper-evident audit records.
- There are many [MCP gateways](https://composio.dev/content/best-mcp-gateway-for-developers), several of them open source, covering identity, allow-lists and logging.

**What we did not find** is a standard pre-run check of live data lineage for agents. DataHub and dbt supply the ingredients. This came from a handful of searches, so it is a lead to test, not proof of a gap.

**So:** do not compete on policy engines, identity or generic gateways. Be the data-evidence check, and make it work inside those products too.

**Who would want it first:** data platform teams already running DataHub or dbt who are starting to let agents run pipelines or edit models. Talk to five of them before building past Tier 1.

## 2. Tier 1: build these first

### C1. Data preflight

**What:** before an agent acts on a dataset, check more than lineage:

| Check | Example finding | Default |
|---|---|---|
| Upstream removed | `raw.orders` is no longer upstream | `HALT` |
| Schema changed | `customer_id` went from integer to text | `HALT` if the action uses it |
| Stale | last updated 3 days ago, limit is 24 hours | `FLAG` |
| Quality failing | an assertion on an upstream failed | `HALT` |
| Deprecated or incident open | the owner marked it do-not-use | `HALT` |
| Upstream added | a new source appeared | `FLAG` |

**Why it is wanted:** a vanished table usually fails by itself. A stale or subtly changed one gives a wrong answer that looks right.
**Builds on:** the lineage guard, its baselines, and other tools on the same DataHub server.
**Size:** M per check. Start with schema and freshness.
**Success:** catches seeded faults in a sample warehouse, with the false-halt rate published.

### C2. Evidence receipts

**What:** a small signed file for each decision: what was asked, what was checked, what was found, the verdict and its place in the audit chain. Anyone with the public key can verify it offline using `cort3x verify receipt.json`.

**Why it is wanted:** most logs ask an auditor to trust whoever runs them. A receipt can go in a pull request, an incident report or a customer review.
**Builds on:** `AccountabilityModule`. Its HMAC chain can only be checked by someone holding the secret, so this adds public-key signatures and heads published somewhere separate.
**Watch for:** receipts must hold hashes or redacted values by default, since arguments can contain personal data or secrets.
**Size:** M.
**Success:** changing any byte fails verification, on a machine with no access to Cort3x.

### C3. Shadow mode and replay

**What:** run all guards without blocking and report what would have happened. Then replay past requests against a changed policy to see the difference before rolling it out.

**Why it is wanted:** nobody turns on something that can stop production without seeing its false alarms first. This is the main barrier to adoption.
**Builds on:** the pipeline and audit trail. Replay needs the evidence from the time to be stored, not just the verdict.
**Watch for:** shadow mode must be unmistakable in the UI and in receipts, so no one believes they are protected.
**Size:** S for shadow, M for replay.
**Success:** a weekly report of would-be halts with a reason for each.

### C4. Approvals and overrides

**What:** a halted action can go to a named person, who sees the evidence and approves or rejects. An approval covers that exact action, expires, and is recorded with a reason. The person asking cannot approve their own request.

**Why it is wanted:** a guard with no way past it gets switched off.
**Builds on:** `BOUNCE` and `HALT`, and the audit trail. The Clarification Gate README already separates hold-for-approval as its own feature.
**Watch for:** if the evidence changes after approval, the approval no longer applies.
**Size:** M; start with the CLI and web UI, then Slack.
**Success:** an approved action runs once and cannot be reused.

## 3. Tier 2: widen the reach

| | Capability | Why it adds value | Size |
|---|---|---|---|
| C5 | **More lineage sources:** dbt manifest, OpenLineage, Unity Catalog behind one interface | DataHub-only limits who can try it. dbt first: it is a local file, so there is no server to set up. Warn when the file is old. | M each |
| C6 | **CI check:** a GitHub Action that runs preflight on pull requests | Easiest way to try Cort3x, with no gateway to install | S |
| C7 | **Coding-agent hooks**, such as Claude Code pre-tool hooks | Reaches agents that run shell commands rather than MCP tools | S |
| C8 | **Blast radius:** list downstream dashboards, models and owners before a change | Turns "blocked" into "this would break 14 dashboards; ask this owner" | M |
| C9 | **Plug-in for other governance tools** | Lets Cort3x add data evidence to a tool people already use, instead of replacing it | M |
| C10 | **OpenTelemetry export** | Verdicts show up in monitoring tools teams already have | S |

## 4. Tier 3: only if customers ask

| | Capability | Why wait |
|---|---|---|
| C11 | **Compliance reports** mapped to the EU AI Act and [OWASP's agentic top 10](https://genai.owasp.org/top-10-for-agentic-applications-2026/) | The EU's stand-alone high-risk rules now start on [2 December 2027](https://www.orrick.com/ja-JP/Insights/2026/07/EU-AI-Act-Update-Digital-Omnibus-Finalizes-8-Compliance-Changes). Needs legal review; never claim it makes someone compliant. |
| C12 | **Memory integrity:** track where each piece of agent memory came from and quarantine what depended on a bad source | A good use of Context Workspace, and it matches OWASP's memory poisoning risk, but needs deep integration with each agent framework |
| C13 | **Checking agent claims:** compare "all tests passed" with recorded evidence | Appealing and distinctive. Start only with claims a machine can check. |
| C14 | **Undo** for reversible actions | Valuable, but different for every tool |
| C15 | **Hosted, multi-tenant version** | Large running cost. The tenant model in SCG is a start. |

## 5. How they rank

Judgment scores, 1 to 5. Effort is reversed, so 5 is easiest. Ties go to what adoption needs first.

| Capability | Wanted | Distinctive | Uses what exists | Ease | Total |
|---|---|---|---|---|---|
| C1 Data preflight | 5 | 5 | 5 | 3 | **18** |
| C2 Evidence receipts | 4 | 4 | 5 | 3 | **16** |
| C3 Shadow and replay | 5 | 3 | 4 | 4 | **16** |
| C6 CI check | 4 | 3 | 4 | 5 | **16** |
| C8 Blast radius | 4 | 4 | 4 | 3 | **15** |
| C4 Approvals | 5 | 2 | 4 | 3 | **14** |
| C5 More lineage sources | 5 | 3 | 3 | 3 | **14** |
| C7 Coding-agent hooks | 4 | 2 | 3 | 5 | **14** |

C4 sits in Tier 1 despite its score because blocking is hard to adopt without it. C6 is the best early add-on: it can ship before the gateway, once lineage works against real sources.

## 6. What not to build

- **Another policy language.** Use Rego, which the repo already has.
- **A general prompt-injection filter.** Crowded, and hard to do well.
- **Agent identity.** Integrate with existing providers.
- **A blockchain.** Signed heads stored separately do the job.
- **More C++ consensus work**, until someone needs several machines to agree.

## 7. Test the idea before building much

1. Ship build-spec steps 1 to 6 with shadow mode.
2. Make one demo: an agent about to publish numbers from a stale, changed table, stopped with a receipt.
3. Get five data teams to run shadow mode for two weeks.
4. **Continue** if at least three find a halt they agree with and want blocking turned on. **Rethink** if the findings are mostly noise, or if they already get this from dbt, DataHub or their gateway.

Track: time to first verdict, share of halts people agree with, overrides per week, delay added per call, and how many users move from shadow to blocking.
