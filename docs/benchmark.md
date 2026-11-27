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
after fallback. Never describe init alone as provider confirmation.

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
