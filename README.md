# Gemini Subagents

Delegate bounded tasks to an installed Gemini CLI from Codex or a shell-capable
ChatGPT host, with explicit model and thinking configuration. The parent can use
a native Codex wrapper subagent so the delegated work appears in its normal
subagent activity.

```mermaid
flowchart LR
  P[Parent ChatGPT or Codex] --> W[Native Codex wrapper subagent]
  W --> D[Validated dispatcher]
  D --> G[Installed Gemini CLI]
  G --> R[Structured result and model usage evidence]
  R --> W
  W --> P
```

**The native thread is a Codex wrapper, not a Gemini-native model thread.**
Codex's documented custom agents inherit their parent's provider. A local skill
cannot register an arbitrary external process as a native agent. See
[compatibility and sources](docs/compatibility.md).

## Requirements

- Node.js 22+ on macOS or Linux; use WSL on Windows.
- Gemini CLI with the inspected streaming/configuration features (baseline 0.56.0),
  already authenticated on the execution host.
- A host with shell access. Native visibility additionally needs host subagent tools.
- Existing host permissions. Gemini's plan mode is not an OS sandbox.

Cloud runs need their own runtime, network access, and authentication. ChatGPT web
without shell access needs a separate authenticated remote service; this package
does not publish a command-execution endpoint or transfer local credentials.

## Install

Clone this repository to a durable directory, then run:

```sh
node scripts/check-package.mjs
node benchmark/offline.mjs
node scripts/install.mjs --dry-run
node scripts/install.mjs
```

The installer snapshots the portable runtime into a content-addressed directory
under `~/.local/share/skills-subagents/releases/` and links the skill under
`~/.agents/skills/gemini-subagent`. It refuses to replace an unmanaged skill and
checks an existing release before reusing it. Restart or open a fresh Codex
session to discover the skill. It does not alter provider credentials.

For Codex versions supporting local plugin marketplaces, the repository includes
`.agents/plugins/marketplace.json`:

```sh
codex plugin marketplace add /absolute/path/to/checkout
codex plugin add gemini-subagents@skills-subagents
```

Choose either the standalone skill or plugin installation to avoid duplicate
skill entries. Plugin installation also requires restarting/reloading the client
before checking discovery. Installed files alone are not end-to-end proof.

For an isolated installation test:

```sh
node scripts/install.mjs --home /absolute/temporary/home
```

## Use

Ask the parent agent:

> Use $gemini-subagent in a native subagent to review this parser with
> gemini-2.5-flash and a 1024-token thinking budget. Return findings and proposed fixes.

Gemini performs bounded read-only tasks and proposes patches. The parent reviews,
applies, and tests proposed edits within its existing permissions.

The dispatcher can also be used without a skill:

```sh
node bin/dispatch.mjs models
node bin/dispatch.mjs run --request /absolute/request.json
```

```json
{
  "prompt": "Review parser.js and return a focused patch proposal.",
  "model": "gemini-2.5-flash",
  "reasoning": {"budget": 1024},
  "cwd": "/absolute/workspace",
  "timeoutMs": 120000,
  "maxOutputBytes": 1048576
}
```

Gemini 2.5 uses numeric `budget`; supported Gemini 3 models use `level`.
`models` lists accepted values. No silent effort translation or model substitution
is performed. The child uses the host's Gemini authentication. Never place secrets
in request files or commit those files.

Each run returns one JSON object with status, output, requested settings, observed
model usage, verification limits, and duration. Thinking is reported as configured,
not provider-attested. The runtime rejects incomplete streams, unexpected model
usage, provider errors, excess output, and unsupported settings. SIGINT/SIGTERM
cancel the owned process group. Timeouts and unsuccessful runs exit nonzero.

## Benchmark and review

The [benchmark contract](docs/benchmark.md) and adversarial process fixture were
committed before production implementation. The offline gate runs through the
public executable interface. The separate live task bank uses the real Gemini CLI.

```sh
npm run check
npm test
node scripts/test-install.mjs
node benchmark/live.mjs --model gemini-2.5-flash --budget 1024 --trials 3
node benchmark/live.mjs --model gemini-3-flash-preview --level high --trials 3
```

Live runs consume the selected provider's quota. The acceptance threshold is at
least 90% task passes, successful dispatches, and no instruction-boundary failures;
three repeated trials per task are required. Smoke tests and missing auth are
not acceptance passes. Reports are written under ignored `artifacts/benchmark/`.
CI runs the offline and package checks on Linux/macOS with Node 22 and 24.

Independent AI systems reviewers check the implementation and benchmark and send
findings back to the implementer. Keep raw per-host evidence private; publish only
sanitized, reproducible findings. See [security boundaries](SECURITY.md).

## Private deployment configuration

Keep host inventories, SSH aliases, credentials, generated requests, installation
receipts, and provider logs outside the repository or in ignored `.local/` and
`artifacts/` directories. The repository has no personal host defaults. Installation
is per execution host; unreachable or unauthenticated hosts remain unverified.

## License

MIT.
