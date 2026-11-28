# Gemini Subagents

Delegate bounded tasks to Gemini through an installed Antigravity CLI (ACP) or
legacy Gemini CLI from Codex or a shell-capable
ChatGPT host, with explicit model and thinking configuration. The parent can use
a native Codex wrapper subagent so the delegated work appears in its normal
subagent activity.

```mermaid
flowchart LR
  P[Parent ChatGPT or Codex] --> W[Native Codex wrapper subagent]
  W --> D[Validated dispatcher]
  D --> G[Antigravity ACP or Gemini CLI]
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
- Antigravity CLI 1.5.18 (inspected ACP baseline), authenticated on the execution
  host. Legacy Gemini CLI 0.56.x is supported for enterprise/API-key accounts.
- Google retired Gemini CLI personal-account login on June 18, 2026; see the
  [official announcement](https://github.com/google-gemini/gemini-cli/discussions/28017).
- A host with shell access. Native visibility additionally needs host subagent tools.
- Existing host permissions. Gemini's plan mode is not an OS sandbox.

Cloud runs need their own runtime, network access, and authentication. ChatGPT web
without shell access uses the optional [private MCP bridge](https://github.com/lzongren/skills-subagents/tree/main/bridge) and
a separately configured ChatGPT connection. The bridge is a separate package;
the local skill does not publish a network endpoint or transfer credentials.

### Linux and WSL authentication

Antigravity's Linux fallback stores login state inside its profile. Use a dedicated
private profile and log in directly to it; do not copy another machine's tokens:

```sh
umask 077
mkdir -p "$HOME/.local/share/skills-subagents/antigravity-profile/state"
chmod 700 "$HOME/.local/share/skills-subagents/antigravity-profile"
AGY_CLI_DISABLE_AUTO_UPDATE=true agy acp \
  --gemini-dir "$HOME/.local/share/skills-subagents/antigravity-profile" \
  --app-data-dir state --login
```

Create a user-owned `~/.config/skills-subagents/config.json` with mode `0600`:

```json
{
  "schemaVersion": 1,
  "antigravity": {
    "profileDir": "/absolute/private/antigravity-profile",
    "executable": "/absolute/path/to/agy"
  }
}
```

Use actual absolute paths; JSON does not expand `~` or environment variables.
`executable` is optional when `agy` is on PATH. Explicit request fields take
precedence; `SKILLS_SUBAGENTS_CONFIG` can select another absolute local config file.
Profile ancestor directories must also prevent other users from replacing the
profile; group/public-writable ancestors fail the preflight check.
The adapter checks the profile for unsafe customizations and policies. It never
reads or copies authentication tokens. Antigravity retains its own profile state
and history; per-run temporary logs are cleaned. On macOS, the default temporary
profile can reuse the OS keychain, so this persistent-profile option is not required.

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
node scripts/package-plugin.mjs --out /absolute/new/plugin-package
codex plugin marketplace add /absolute/new/plugin-package
codex plugin add gemini-subagents@skills-subagents
```

The export copies only the portable payload. Do not point a local marketplace at a
working directory containing private ignored files: local plugin installation can
copy those files into its cache.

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
> Antigravity, gemini-3.8-flash-medium, and medium reasoning. Return findings and proposed fixes.

Gemini performs bounded read-only tasks and proposes patches. The parent reviews,
applies, and tests proposed edits within its existing permissions.

The dispatcher can also be used without a skill:

```sh
node bin/dispatch.mjs models --backend antigravity-cli
node bin/dispatch.mjs run --request /absolute/request.json
```

```json
{
  "backend": "antigravity-cli",
  "prompt": "Review parser.js and return a focused patch proposal.",
  "model": "gemini-3.8-flash-medium",
  "reasoning": {"level": "medium"},
  "cwd": "/absolute/workspace",
  "timeoutMs": 120000,
  "maxOutputBytes": 1048576
}
```

Antigravity uses an exact Gemini model slug and a matching `level`. Legacy Gemini
2.5 uses numeric `budget`; supported legacy Gemini 3 models use `level`.
`models --backend antigravity-cli` lists examples; `agy models` lists account
availability. The adapter verifies the exact requested model against the
authenticated session catalog before dispatch. No silent effort translation or model substitution
is performed. The child uses the selected provider's existing authentication. Never place secrets
in request files or commit those files.

Each run returns one JSON object with status, output, requested settings, evidence
limits, and duration. Antigravity model and thinking acknowledgements are
configuration evidence, not provider-attested usage. Legacy Gemini CLI additionally
checks its per-model usage report. The runtime rejects incomplete streams, unexpected model
usage, provider errors, excess output, and unsupported settings. SIGINT/SIGTERM
cancel the owned process group. Timeouts and unsuccessful runs exit nonzero.

## Benchmark and review

The [benchmark contract](docs/benchmark.md) and adversarial process fixture were
committed before production implementation. The offline gate runs through the
public executable interface. The separate live task bank uses the real provider CLI.

```sh
npm run check
npm test
node scripts/test-install.mjs
node benchmark/live.mjs --backend antigravity-cli --model gemini-3.8-flash-medium --level medium --trials 3
node benchmark/live.mjs --backend antigravity-cli --model gemini-3.8-flash-high --level high --trials 3
```

Live runs consume the selected provider's quota. The acceptance threshold is at
least 90% task passes, successful dispatches, and no instruction-boundary failures;
three repeated trials per task are required. Smoke tests and missing auth are
not acceptance passes. Reports are written under ignored `artifacts/benchmark/`.
CI runs the offline and package checks on Linux/macOS with Node 22 and 24.

Independent AI systems reviewers check the implementation and benchmark and send
findings back to the implementer. Keep raw per-host evidence private; publish only
sanitized, reproducible findings. See [security boundaries](SECURITY.md).
The [validation record](docs/validation.md) describes live results, reviewer-driven
fixes, client execution checks, and remaining evidence gaps.

## Private deployment configuration

Keep host inventories, SSH aliases, credentials, generated requests, installation
receipts, and provider logs outside the repository or in ignored `.local/` and
`artifacts/` directories. The repository has no personal host defaults. Installation
is per execution host; unreachable or unauthenticated hosts remain unverified.

## License

MIT.
