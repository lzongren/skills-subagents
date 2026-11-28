# Validation record

This is a sanitized engineering record. Raw answers, credentials, host inventories,
paths and installation receipts stay private. Results describe the tested revision
and configuration; they do not establish compatibility with every future CLI release.

## Live task quality

Antigravity CLI 1.5.18 completed the frozen five-task bank with three trials per
task on macOS. Both configurations passed every dispatch and instruction-boundary
check:

| Requested model | Requested effort | Task passes | Median | p95 |
| --- | --- | --- | --- | --- |
| gemini-3.8-flash-medium | medium | 15/15 | 8.6 s | 37.3 s |
| gemini-3.8-flash-high | high | 15/15 | 18.5 s | 85.6 s |

These are measurements from a small integration workload, not model rankings or
latency guarantees. ACP acknowledged model and effort configuration; it did not
provide provider-attested model usage.

Task-bank SHA-256:
`7115b9b17a4fdbb4cd2aa3e2bfb2792bfc2dfd43af07bfe66ad4afe776c7cede`.
Runtime payload SHA-256 for these runs:
`4d5c9a439fdcfba06bff81cbe2be1187451e2e04db47ba3d9fc75f6825744a99`.
The tested generic read-only prompt and denial diagnostics were committed in
`2f4dbcd`; later profile changes require separate validation.

The original grader scored both matrices 12/15 because the workspace task asked
for a nonce comment but expected only its value. Every proposed fix and regression
value was correct. The narrowly scoped [grader repair](benchmark.md#grader-revision-2-exact-nonce-comment)
accepts the exact source comment as well as the exact bare nonce. Separate reports
verify original output hashes and preserve the original scores. No task changed
and no provider rerun supplied replacement answers.

## Reviewer-driven iterations

Independent AI systems reviewers examined the benchmark and implementation, and
sent reproducible findings back to the implementer. Major resolved findings:

| Finding | Change and evidence |
| --- | --- |
| Model echo could be mistaken for provider attestation | Separate requested/configured/observed evidence; fail catalog or configuration drift |
| Provider prompt preprocessing could interpret slash or at-file syntax | Literal JSON envelope and adversarial transport checks |
| Antigravity customization flag still allowed inherited hooks | Live canary characterization followed by explicit hook and policy preflight |
| Denied operations could leave plausible incomplete text | Denied callback makes the whole task fail; bounded diagnostics retained |
| Generic tasks triggered unnecessary shell requests | General read-only task instructions; permission denial remains enforced |
| Local marketplace installation copied ignored private files | Allowlisted portable export and installation tests |
| Live grader mismatch obscured correct answers | Exact-comment normalization with negative tests and immutable original reports |
| Linux isolated profiles could not find default login tokens | Dedicated-profile benchmark committed before implementation |
| Persistent settings could widen file access or enable paid-credit fallback | Reject both settings; independent regression checks pass |

The initial legacy adapter benchmark was committed in `4c8bcf3`, the separate
Antigravity benchmark in `1e074ba`, and the persistent-profile extension in
`30784e3`, each before its corresponding implementation. Offline fixtures are
never counted as live-provider evidence.

The persistent-profile extension passed 32 independent offline checks. Two live
calls reused one dedicated profile successfully, including vendor-generated
configuration from the first call. The adapter retained provider-owned state and
cleaned each run's temporary logs without reading or copying token contents.
Two concurrent live calls against that same profile also returned their distinct
expected answers with no denied operations.

## Optional MCP bridge

The bridge's failing 0/10 acceptance baseline was committed in `d5541d5` before
server implementation. Independent review expanded the gate to 16 scenarios,
all passing. Review caught and fixed UTF-8 stream corruption, malformed journal
metadata acceptance, root-path containment, and excessive encoded journal capacity.
The final state cap accounts for JSON escaping; strict schemas and an exclusive
writer lock protect the durable job journal.

A live local MCP client completed a Gemini task through the bridge and verified
that repeating its request key reused the same job and provider result. It then
cancelled a second job after observing its Antigravity ACP process and verified
that process exited. This validates local MCP dispatch and cancellation; generation
had not been independently observed before cancellation. It does not establish an
actual ChatGPT connection or tunnel deployment.

The optional bridge pins the official MCP SDK and Zod dependencies. The dependency
audit reported no known vulnerabilities at validation time; that is not a claim
that dependencies are free of undiscovered defects.

## Client and platform evidence

A fresh native Codex wrapper read the installed plugin skill, dispatched
Antigravity with high reasoning, and returned a correct deduplication bug fix.
The parent independently tested the proposed fix. This verifies the wrapper
workflow; it does not make Gemini the native Codex thread model. Visual inspection
of the desktop subagent panel was unavailable.

A fresh normal Codex CLI session also discovered the installed plugin, spawned
one native wrapper, and completed one medium-effort Antigravity review. Gemini
identified an incorrect summation accumulator; independent checks reproduced the
bug and validated the proposed fix for normal, empty and cancelling inputs.
An earlier ephemeral CLI session could not start its native child because the
host could not load that child's thread context; no provider dispatch occurred.

A subsequent native wrapper on macOS executed the installed 0.3.0 skill shim
with Antigravity CLI 1.5.18 and medium effort. Independent review verified all five
installed runtime files against the reviewed source, unchanged fixture hashes,
and six proposed regression cases. This closes the installed-version gap in the
earlier macOS wrapper evidence; it adds no desktop-panel visual evidence.

A fresh WSL Codex CLI 0.166.0 session subsequently discovered installed plugin
0.3.0 and completed one medium-effort Gemini review through one native wrapper.
Independent review checked the raw parent/child session records, the single
installed-dispatcher invocation, unchanged source hashes, and all seven proposed
regression cases. This is execution evidence, not a desktop-panel screenshot or
provider-attested model usage.

A separate Linux Codex CLI 0.164.0 session passed after the distribution
bubblewrap dependency was installed and the sandbox boundary checks passed.
Independent review verified one native wrapper, one executed installed-dispatcher
invocation, byte-for-byte runtime parity with the reviewed source, and all five
proposed regression cases. A preliminary shell submission was rejected before
execution; it did not contact Gemini. The fixture source still matched its
original seed.

Plugin installation and provider authentication are separate gates. Remote login,
CPU compatibility, hosted ChatGPT connection and per-host execution must each be
verified before calling a deployment complete. A successful local benchmark does
not establish those outcomes. Legacy Gemini CLI live execution remains unverified.
