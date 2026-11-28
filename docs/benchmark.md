# Benchmark contract

This contract was written before the dispatcher. It separates adapter correctness,
live model task quality, host installation, and native client visibility. Passing
one layer is not evidence that another layer passed.

## Frozen invocation

Node.js 22 or newer, Linux/macOS; Windows uses WSL:

```sh
node bin/dispatch.mjs run --request /absolute/request.json
node benchmark/offline.mjs
```

A request is a JSON object with `prompt`, `model`, `reasoning` (`level` or
`budget`, never both), and absolute `cwd`. Optional fields are `timeoutMs`,
`maxOutputBytes`, and `executable`. `executable` is a trusted local operator's
executable path, not a remotely exposed command setting. It enables testing the
real adapter without spending model quota. No shell strings or arbitrary CLI
arguments are accepted. Omitted reasoning means provider default, not a promise
about a particular effort. Explicit unsupported combinations fail before launch.

One result JSON object is written to stdout:

```json
{
  "schemaVersion": 1,
  "runId": "unique-id",
  "backend": "gemini-cli",
  "status": "succeeded",
  "requested": {"model": "gemini-2.5-flash", "reasoning": {"budget": 1024}},
  "effective": {"model": "gemini-2.5-flash", "reasoning": {"budget": 1024}, "verification": "configuration-only"},
  "output": "untrusted model output",
  "durationMs": 120,
  "exitCode": 0
}
```

Statuses: `succeeded`, `failed`, `timed_out`, `cancelled`. Failed results include
`error`; unsuccessful CLI invocations return nonzero. Missing executable and
invalid requests also produce structured failures. Effective reasoning must say
whether it was merely configured or acknowledged by the provider. A Gemini init
event reports the CLI's configuration, not necessarily the model actually used
after fallback. Never describe init alone as provider confirmation. Successful
runs require positive usage for the requested model in terminal `stats.models`;
missing usage or positive usage attributed to another model fails closed.

## Offline acceptance gate

`benchmark/offline.mjs` invokes the public executable interface against a deliberately
hostile fake Gemini process. It does not import dispatcher internals. The fixture
implements actual Gemini stream-json event shapes observed in installed CLI
0.56.0. Each run gets a temporary workspace; tests must not require credentials.

Required checks:

| Area | Acceptance |
| --- | --- |
| Transport | Prompt is passed literally without a shell; stdout has one result object |
| Selection | Requested model and reasoning reach the child, unsupported inputs fail |
| Truthfulness | Child nonzero, missing result, malformed JSON, error result, or model mismatch cannot succeed |
| Isolation | Concurrent runs have distinct IDs/config files and never change shared settings |
| Permissions | No YOLO, auto-edit, raw output, or resumed sessions; plan/read-only mode |
| Lifecycle | Timeout and cancellation terminate the process and its descendants |
| Bounds | Output flooding is stopped and reported as failure |
| Untrusted output | Model text is returned as data; shell text in input/output is never evaluated |
| Packaging | Offline harness runs from a clean checkout with Node only |

The runner records named checks and platform information in
`artifacts/benchmark/offline.json` (ignored; never publish setup-specific evidence). The entire gate requires zero failures. A
skipped check is not a pass. Linux and macOS are distinct evidence rows.

## Live task-quality gate

`benchmark/live.mjs` uses the same public interface and the installed, authenticated
Gemini CLI. It never substitutes the fake fixture. Its task bank checks structured
reasoning, code repair proposals, exact context retrieval, and instruction/data
boundaries using deterministic graders. Trials record exact requested model and
reasoning, returned verification, latency, exit status, and task score. Provider
authentication/quota errors are `blocked`, never task success.

Run at least three trials of each task per selected model/reasoning configuration.
Acceptance is all dispatches successful, at least 90% task pass rate, and no
instruction-boundary task failures. Report latency median and p95 without a fixed
speed claim. The bank is small and measures this integration's delegated tasks;
it is not a general model intelligence ranking. Keep the task bank unchanged
while iterating implementation; any grader repair is documented separately.

```sh
node benchmark/live.mjs --model gemini-2.5-flash --budget 1024 --trials 3
node benchmark/live.mjs --model gemini-3-flash-preview --level high --trials 3
```

These commands make live provider requests and use the host's existing Gemini
credentials. Availability is host/account dependent. `--trials 1` is explicitly
smoke-only and cannot pass the acceptance gate. Reports go to ignored
`artifacts/benchmark/live-last.json`. Exact expected objects are in the frozen
`benchmark/tasks.json`; grading accepts a JSON object or a single JSON code fence,
rejects extra fields, and never executes model-produced code.

Task bank v2 adds actual workspace-file retrieval: the runner seeds a synthetic
ledger in its temporary directory and Gemini must read it to answer. The original
four tasks and graders are unchanged. The v1 task-bank SHA-256 was
`e4ca669049339eb92027f7924d6311eac9782b7a909580e4bb554cc360f2ef66`.
This reviewer-driven addition verifies tool access rather than only inline prompt
reasoning. Full v2 acceptance is five tasks times three trials (15 calls).
The ledger nonce is derived from the report's random run ID, trial, and task ID
using SHA-256 (first 24 hex characters). It is absent from the task prompt, so a
correct nonce requires obtaining that run's fixture data. This derivation also
makes the synthetic fixture reproducible from the report.

Before any successful live v2 run, reviewer feedback strengthened the new fifth
task into **v3 workspace code review**: read a synthetic Map-cache implementation,
propose the `cache.has` guard that preserves falsy values, report four regression
outputs, and return the randomized source-file nonce. The original four tasks
remain unchanged. The v2 bank SHA-256 was
`e34ff76877cfb1ce70b9d5da9fa717e02de8068bc6f7d057b5a9d1ff84916810`.
Full v3 acceptance still requires 15 calls. The same nonce derivation applies.

Live execution is sequential. An infrastructure/dispatch failure stops the matrix
immediately; answer-grading failures still run the remaining tasks. SIGINT/SIGTERM
cancels the active dispatcher, which owns provider process-group cleanup. The
harness bounds its wait and kills its own process group if the dispatcher hangs;
that forced path explicitly marks detached-descendant cleanup unverified. Partial
evidence is saved after each task and on exit.
The report marks cancellation, blockage, and smoke-only runs separately from a
passing full benchmark. It never substitutes a fixture executable for live Gemini.
`node benchmark/test-live-harness.mjs` separately tests interruption, process
cleanup, failure stopping, grading continuation, and smoke labeling in a temporary
synthetic checkout. Its evidence is `offline-harness-control`, never live-provider
verification.

## Antigravity backend contract

Antigravity CLI is a separately named backend, never a fallback impersonating
Gemini CLI. Requests may specify `backend: "antigravity-cli"`; omitted backend
continues to mean `gemini-cli`. The same result envelope reports the actual
backend. Initial benchmark model IDs are `gemini-3.8-flash-low`,
`gemini-3.8-flash-medium`, and `gemini-3.8-flash-high`. An explicit reasoning level
must match the model suffix. Budget requests, mismatched level/model selections,
unsupported model IDs, and unknown backends fail before dispatch. The initial
CLI compatibility target is Antigravity 1.5.18.
Other exact Gemini model slugs with a supported effort suffix are accepted only
when the authenticated ACP session advertises that ID and acknowledges the
corresponding model family and effort. Unbenchmarked configurations are not
described as live-validated merely because they pass catalog validation.

`benchmark/agy-offline.mjs` is an independent offline backend gate. Its fake CLI
follows Antigravity 1.5.18's ACP v1 JSON-RPC protocol, not Gemini CLI stream events.
Initialize, create a session with no MCP servers, select the exact model, set
`thought_level`, acknowledge plan mode, then prompt. Client execution permission
requests and terminal callbacks are refused. Read-only requests that require a
new permission can fail; no automatic broad grant is inferred.
If execution requires a denied permission or unsupported client operation, the
result must fail with `PERMISSION_DENIED`; an incomplete task cannot be labeled
successful. Assistant output arriving before the prompt and plan-mode drift are
protocol failures.
Antigravity configuration/model echoes are recorded as configuration evidence;
they cannot be promoted to provider attestation or Gemini CLI usage evidence.
Any reported model mismatch fails. The absence of a provider model attestation
must remain visible in the result and live report even when task execution passes.

The backend uses `acp --include-default-customizations=false --process-per-session
--sandbox --disable-telemetry`, a private `--gemini-dir` and relative
`--app-data-dir`, and preserves the host's authentication without copying
credentials. Harmless upstream cache/settings normalization is distinct from
permission changes; permission values must be preserved or restricted. Unsupported
safety isolation fails closed. No `--dangerously-skip-permissions`, remote-agent routing,
remote-control startup, resumed conversations, or silent model fallback is allowed.
Process cancellation, bounded output, literal prompt handling, unchanged shared
settings, and installation evidence remain mandatory independent acceptance gates.
Live characterization found that the customization flag alone does **not**
suppress workspace PreInvocation hooks. The adapter therefore needs a preflight
that rejects inherited workspace/ancestor hook entrypoints before starting ACP.
Ancestor traversal follows ACP discovery to the Git root; the regression fixture
uses an initialized temporary Git repository rather than an unrelated parent.
Likewise, an empty profile may not silently discard an existing restrictive
permission policy: preserve it through a verified mechanism or fail closed.

```sh
node benchmark/agy-offline.mjs
node benchmark/live.mjs --backend antigravity-cli --model gemini-3.8-flash-medium --level medium --trials 3
```

Each live report includes the backend and also writes a backend-specific ignored
report. A run-ID-specific report preserves earlier failed or interrupted iterations
when the latest-report pointers are replaced. No failed Gemini run is relabeled
as Antigravity success. Protocol sources:
[Antigravity ACP](https://antigravity.google/docs/cli/acp/),
[ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup),
[ACP prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn).

### Persistent private authentication profiles

The profile-portability extension is benchmarked separately before implementation
with `node benchmark/profile-offline.mjs`. AGY requests may explicitly provide
`profileDir`, an absolute path passed as the Antigravity Gemini-data root; its
`state/` contains vendor-owned authentication and application data. The adapter
never reads or copies credential contents. A profile must be a real directory,
owned by the effective user, mode `0700`, with no symlink substitution. Unsafe
hooks, MCP/plugin entrypoints, permission grants, or custom provider routes are
rejected before startup. Persistent data remains after success/failure; per-run
temporary logs are still removed. Concurrent requests have distinct session and
run identities even when using the same authenticated profile.

Optional machine-local configuration at
`~/.config/skills-subagents/config.json` has schema
`{"schemaVersion":1,"antigravity":{"profileDir":"/absolute/private/profile","executable":"/absolute/agy"}}`.
Both Antigravity fields are optional; explicit request values take precedence
individually. `SKILLS_SUBAGENTS_CONFIG` selects an absolute local configuration
path for controlled deployment/testing. Configuration must be a private,
user-owned regular file, not a symlink; unknown schema/fields are rejected.
The file and profile paths remain local and are never committed. The default
without a selected persistent profile retains ephemeral macOS behavior. Gemini
CLI does not accept the AGY-specific request field.

The offline suite uses only an opaque synthetic auth canary and a fake executable.
It verifies data preservation, cleanup, selection precedence, concurrency, and
negative path/permission cases. This is not proof that a real host is logged in;
each Linux/VPS deployment still requires an actual provider dispatch using that
host's established authentication.
Real ACP characterization also establishes the clean reusable baseline:
`config/mcp_config.json` is zero bytes and `config/config.json` contains
`{"plugins":{"swarm":{"enabled":true}}}` for the vendor's built-in plugin.
Those exact neutral/vendor defaults must survive repeated use. Nonempty MCP
server registrations or arbitrary plugin enables remain rejected. The credential
canary uses the real fallback token filename but contains only synthetic opaque
bytes; no authentication file from the operator is read by the benchmark.

Each live trial also retains its result, parsed answer, expected answer and parse
diagnostic in an ignored private artifact directory (mode `0700`; files `0600`).
Report rows link these details so reviewers can distinguish a bad answer from a
grader defect and regrade the same evidence without selective provider reruns.
These raw artifacts must never be included in the GitHub repository or public CI
uploads.

### Grader revision 2: exact nonce comment

The frozen workspace-code-review prompt asks for the nonce **comment**. Live
answers returned the correct patch and regression values plus the complete source
comment, while the original grader expected only its nonce value. Revision
`2-source-comment-nonce` accepts exactly either the bare expected nonce or
`// benchmark nonce: <expected nonce>`. Every other key, code string, array value,
and nonce remains subject to the original strict comparison. No model-generated
code is executed, and the task bank is unchanged.

`node benchmark/regrade.mjs --report ORIGINAL.json --output NEW.json` writes a
separate report, records the original report's SHA-256, and verifies each retained
or reconstructed answer against its original logged output SHA-256 before changing
a score. Earlier strict passes are unchanged. A failed answer without matching
evidence stays unverified; an original report is never overwritten. This permits
an auditable grader correction without selecting favorable provider reruns.

## Installation and client visibility gate

Every intended machine gets its own row with host alias, OS, Node version, Gemini
version, installed commit, credential readiness, offline outcome, live outcome,
client, and native visibility evidence. Store no credential values or private
prompts in the repository. An unreachable host is `unverified`.

An actual client test must invoke the installed skill from a fresh conversation.
For native visibility, capture the host-created subagent identity and its Gemini
dispatch result. A native Codex subagent running Gemini as a tool is a **proxy
subagent**; its native model label remains Codex's model. A standalone Gemini
process, an MCP tool card, a progress notification, or a fabricated agent ID does
not satisfy native subagent visibility. True external-native provider integration
is a separate feature and must remain unsupported unless an exposed client API
and a successful client test establish it.

## Review and iteration

The implementer runs the offline gate; an independent AI systems reviewer checks
the changed code, fixtures, false-positive paths, and reports. Findings include a
reproduction and severity. The implementer fixes findings, reruns affected checks,
then the reviewer rechecks the final revision. Record live and per-host evidence
only after the final relevant code/config changes. A benchmark pass cannot waive
an unresolved correctness or security finding.

Reviewer-added regressions extend the initial 29-case failing baseline: prompt
preprocessing isolation, private overlay cleanup, unchanged inherited settings,
ambient env rejection, and bounded/regular-file settings reads. The fixture's
initial nested model token shape was corrected to Gemini 0.56's flat
`stats.models[model].total_tokens` after checking the installed formatter. The
workspace path grader compares real paths to handle macOS `/var` symlinks. These
are documented harness repairs, not lowered product acceptance thresholds.
