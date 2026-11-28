# Compatibility and evidence boundaries

Research baseline: 2026-11-27; Gemini CLI 0.56.0 and Codex CLI 0.169.0.
These are inspected versions, not a claim that every later version is compatible.
The initial adapter accepts Gemini CLI 0.56.x and rejects other release lines
until their configuration and event behavior have been validated.

## Codex Linux sandbox prerequisites

Codex's Linux sandbox requires a working bubblewrap installation and any matching
host security profile. On Ubuntu with AppArmor user-namespace restrictions, a
missing distribution `bubblewrap` package can leave the bundled helper unable
to start commands even though provider authentication works. Use the supported
distribution package and its narrow AppArmor profile; keep the host restrictions
enabled. See the official [sandbox prerequisites](https://learn.chatgpt.com/docs/sandboxing#prerequisites).

A validated repair restored workspace writes while still denying sibling-file
writes, protected `.git` writes, and access to a positively tested host loopback
listener under a network-disabled workspace profile. Check these boundaries
before retrying delegation. The deprecated legacy Landlock option is not an
equivalent fallback for filesystem-restricted execution in the inspected Codex
version. See [permission enforcement](https://learn.chatgpt.com/docs/permissions#how-enforcement-works).

## Gemini CLI account availability

Google announced that Gemini CLI stopped serving free individual, Google AI
Pro, and Google AI Ultra accounts on **June 18, 2026**. Enterprise users with
Gemini Code Assist licenses and API-key authentication were unaffected by that
change. The announcement directs individual users to Antigravity CLI. See
Google's [official transition announcement](https://github.com/google-gemini/gemini-cli/discussions/28017).

An installed Gemini executable and a cached login therefore do not establish
that Gemini CLI can serve requests. This repository's Gemini adapter requires
an eligible authentication route. Antigravity is a different CLI protocol;
support requires its own benchmark and adapter, not substituting `agy` into
the Gemini executable field or bypassing provider restrictions.

## Antigravity protocol baseline

Antigravity CLI 1.5.18 was inspected separately. Its headless JSON format is
different from Gemini CLI's. The adapter uses **ACP version 1**,
JSON-RPC over stdin/stdout, rather than translating Gemini arguments. ACP
reuses the CLI's installed authentication. See Google's
[ACP integration guide](https://antigravity.google/docs/ide/extensions/acp).

The inspected ACP command accepts `--include-default-customizations=false`,
`--process-per-session`, and `--sandbox`. The main headless command rejects
`--include-default-customizations`; a successful `--help` invocation does not
prove otherwise. `--gemini-dir` accepts an absolute temporary directory,
whereas `--app-data-dir` requires a relative child name. Initialization and
session creation with these controls were observed without copying credentials.
Live synthetic tasks subsequently verified successful provider inference,
native file reading, and denial of explicit file-write and shell-command
permission requests. Those checks used disposable workspaces and existing
authentication; they did not verify other hosts or all possible tools.

**The customization flag does not disable hooks.** A live canary placed
harmless `PreInvocation` marker hooks in both the temporary global config and
workspace `.agents/hooks.json`; both ran with the flag set to `false`, as well
as in a positive control with `true`. An empty temporary global profile and
preflight rejection of executable workspace customizations are therefore
necessary. A persistent profile must pass the same checks before every run.
See the upstream [hook format](https://antigravity.google/docs/hooks/).

`session/new` returns available model IDs and session configuration options.
The inspected server accepts `session/set_model`,
`session/set_config_option` with `configId: "thought_level"`, and
`session/set_mode`. Model choices and thinking levels must be validated against
the returned options. Acknowledged configuration is not independent evidence
of which provider model answered. The
[ACP configuration specification](https://agentclientprotocol.com/protocol/v1/session-config-options)
defines these session controls.

ACP permission callbacks must be denied for prohibited actions. Existing allow
rules can skip callbacks, so callbacks alone do not establish read-only
execution. Filesystem and terminal delegation, workspace containment, inherited
restrictions, cancellation, and customization suppression require explicit
tests. Do not weaken existing restrictions or use
`--dangerously-skip-permissions`. Native file reads were observed without a
client `fs/read_text_file` request, despite advertising that capability. Client
filesystem callbacks therefore do not contain every native tool's access;
the parent execution sandbox remains the filesystem boundary. A denied action
can finish with `stopReason: "end_turn"` and no answer text: do not report that
as a successful answer. See the provider's
[permission rules](https://antigravity.google/docs/permissions/).

Two further live checks on the pinned macOS CLI requested a synthetic file
outside the workspace, first by absolute path and then through an in-workspace
symlink. Both triggered a read permission request, which the adapter denied;
neither disclosed the synthetic contents. These observations establish those
provider checks, not an operating-system sandbox or exhaustive tool containment.
A separate outside-directory search request was declined by the model without
a tool callback; that refusal is not enforcement evidence.

Plan mode also adds a planning workflow; it is not itself a read-only security
boundary. A generic delegation instruction should request direct answers,
inline reasoning, and native read/search tools only when needed, without
shell-based exploration or planning artifacts. A synthetic dependency-and-sum
task completed in plan mode with this guidance and no permission requests.
The guidance improves task behavior; the denial gates remain authoritative.
See [execution modes](https://antigravity.google/docs/cli/modes/).

Normal CLI startup may write authentication/cache state and normalize settings;
session-only overrides do not promise byte-for-byte preservation of upstream
state. No supported headless settings keys named `hooksDisabled`,
`pluginsDisabled`, or `mcpDisabled` were found in the published
[settings schema](https://antigravity.google/schemas/v1/settings.json).
Set `AGY_CLI_DISABLE_AUTO_UPDATE=true` in the child environment, including
version probes, to keep the validated binary stable; the value is the literal
`true`. See [CLI updater troubleshooting](https://antigravity.google/docs/cli/troubleshooting?authuser=09).

Authentication reuse is platform-dependent. Google documents OS-keyring
authentication, including Linux Secret Service over D-Bus. A successful login
in the ordinary CLI does not prove that an isolated profile can reuse it.
The inspected binary also supports file-backed token storage. A metadata-only
Linux/SSH trace of ACP initialization and session creation observed attempts
only at `<gemini-dir>/<app-data-dir>/antigravity-oauth-token`, returning
`ENOENT` and `Authentication required`; it observed no default-profile token
lookup. The trace covered file lookup syscalls, not credential contents, and
sent no model prompt. An ordinary file-backed CLI login therefore cannot be
assumed available to the fresh isolated profile. Do not generalize the macOS
keyring result to headless Linux or WSL. Verify an actual adapter task on each
host after sign-in; do not copy credentials or claim that installation
establishes authentication. No separate documented authentication-root override
was found in the inspected ACP interface.

The adapter accepts an explicit `profileDir` for provider-managed authentication
that must survive across runs. This must be an existing, user-owned directory
with mode `0700`; the adapter passes it as `--gemini-dir` with
`--app-data-dir state`. Sign in through the provider's own command:

```sh
agy acp --gemini-dir /absolute/private/provider-profile --app-data-dir state --login
```

The adapter neither opens nor copies token contents. It validates relevant
configuration and token-file metadata, and refuses executable customizations
or incompatible policies. Existing default-profile restrictions are still
checked. A clean provider startup creates an empty `config/mcp_config.json`
and `config/config.json` containing the builtin swarm setting; those observed
defaults are allowed so the profile can be reused. This does not establish
that every provider builtin is disabled.

Persistent profiles retain provider-owned authentication, caches, databases,
and potentially conversation state. Only the adapter's separate per-run
temporary files are removed. The result marks this with
`stateRetention: "persistent-provider-profile"`. Without `profileDir`, the
profile remains temporary. Local defaults may name the profile and executable
in a private mode-`0600` `~/.config/skills-subagents/config.json`; this is
machine configuration and must remain outside Git. Repeated macOS provider
tasks establish reuse on that tested host; two simultaneous tasks also completed
against one profile with distinct run IDs. That observation does not establish
Linux file-token refresh safety or arbitrary concurrency. A Linux lookup trace
or an offline fixture does not establish authenticated Linux/WSL operation.

## Native subagent visibility

A supported integration is a **native Codex wrapper subagent** that invokes
Gemini CLI and returns its result. The wrapper has a native thread, lifecycle,
and activity panel. Gemini remains a child process of that wrapper; the native
thread's model label continues to describe the Codex wrapper. Calling an MCP
tool or starting a shell process alone does not register a native subagent.

Codex custom agent files inherit their parent's model provider, permissions,
and MCP servers. A skill cannot turn a native Codex agent into a Gemini model
by setting `model_provider` in a custom agent file. No documented extension
interface was found for importing arbitrary external agent execution as a
native Gemini-powered thread. See the official
[subagent and custom agent documentation](https://learn.chatgpt.com/docs/agent-configuration/subagents).

| Surface | Available integration | Required verification |
| --- | --- | --- |
| Codex desktop on a local or connected host | Skill launches Gemini within a native wrapper subagent | Inspect wrapper activity and successful real Gemini result on that host |
| Codex CLI | Installed skill plus native wrapper when subagents are available | Verify skill discovery and a real delegated run; inspect `/subagents` |
| Codex Cloud | Repository skill and runtime installed in its execution environment | Verify executable, network access, credentials, and delegation in an actual cloud task |
| ChatGPT Work with shell-capable host | Wrapper can invoke a locally available runtime if its tools permit | Verify the actual account, surface, execution host, and result |
| ChatGPT web without a shell-capable host | Requires an authenticated remote service, such as remote MCP | Local plugin installation alone cannot expose another computer's CLI |

An offline test, package install, or local run does not establish cloud/web
support. Report unavailable surfaces as unverified or blocked, never passed.

## ChatGPT without shell access

The supported connection is an MCP server reached through public HTTPS or a
private Secure MCP Tunnel. A local skill alone cannot provide this connection.
ChatGPT custom MCP supports Streamable HTTP and SSE; connection authentication
can use OAuth, no authentication, or mixed access. See the official
[connection and testing guide](https://developers.openai.com/plugins/deploy/connect-chatgpt).

A private tunnel can forward to a local stdio bridge without opening inbound
ports. Setup requires a tunnel ID, a runtime key with Tunnels Read and Use,
the appropriate Platform organization and ChatGPT workspace association, and
a running client with outbound HTTPS access. Creating the tunnel requires
Read and Manage. The tunnel's documented request deadline is 120 seconds, so
long delegations should use bounded `submit`, `status`, and `cancel` calls.
Use fixed operator-configured workspace, executable, and authentication-profile
paths; never accept those paths from remote tool arguments. Jobs and retained
results need limits, expiry, cancellation, and access control. See
[Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels).

The stdio transport shares one child per channel without independent MCP
session isolation. Limit the initial bridge to one trusted operator's private
connection. Run only one active tunnel client per tunnel ID, including during
upgrades. Use a durable job record before acknowledging or launching work;
after restart, mark unfinished jobs interrupted and never replay provider calls
automatically. A job ID is not authentication. See the client's
[stdio deployment limits](https://github.com/openai/tunnel-client/blob/master/docs/configuration.md#stdio-deployment-limits).

The optional bridge keeps its operator configuration, provider profile, and job
state outside the delegated workspace. Its private journal retains model results
and request hashes, while original task prompts remain in memory; model results
may themselves repeat input text. Retention ends duplicate-submission protection.
Within that period, the same key and task return the original job, including
after restart, and conflicting content fails. The encoded journal is capped at
64 MiB, with a default capacity of 32 retained jobs. Durable storage failure
prevents new work from launching.

Cancellation reports its observed lifecycle evidence. The worker aborts provider
work when its bridge IPC connection disappears; crash recovery still marks
unfinished jobs interrupted with termination unverified. It never replays those
jobs or signals saved PIDs. A stale process lock requires explicit operator
recovery after checking that previous work has stopped. Sixteen independent
offline bridge checks passed; this establishes local implementation behavior,
not a deployed ChatGPT connection.
An independently launched tunnel server does not inherit a Codex task's sandbox.
Fixed workspace paths alone do not enforce filesystem confinement. A deployment
accepting untrusted remote tasks must supply a reviewed host sandbox or an
isolated execution account and workspace; the native permission observations
above do not replace that boundary.

The bridge need not invoke an OpenAI model API. The tunnel still requires a
Platform runtime credential; the reviewed documentation does not establish a
price or waive account requirements. Release
[v0.0.21](https://github.com/openai/tunnel-client/releases/tag/v0.0.21)
provides Linux, macOS, and Windows builds for AMD64 and ARM64. Verify the
supported installation instructions and current release before deployment.

This architecture is not evidence of a connected ChatGPT deployment. An actual
ChatGPT tool call, authenticated provider result, and cancellation check remain
required. MCP execution by itself also does not create a native Codex subagent
thread. Public plugin submission requires a public HTTPS endpoint; private
tunnels support private connections rather than public-directory distribution.

## Gemini invocation and reasoning

Gemini 0.56.0 supports `--model`, headless `--prompt`,
`--output-format stream-json`, `--approval-mode plan`, and `--extensions none`.
There is no inspected CLI flag named `--reasoning-level`.
Reasoning is configured through `modelConfigs.customOverrides`, for example:

```json
{
  "modelConfigs": {
    "customOverrides": [
      {
        "match": {"model": "gemini-3.1-pro-preview", "overrideScope": "core"},
        "modelConfig": {
          "generateContentConfig": {"thinkingConfig": {"thinkingLevel": "HIGH"}}
        }
      }
    ]
  }
}
```

Gemini 3.1 Pro supports low, medium, and high thinking; Gemini 3 Pro supports
low and high; Gemini 3 Flash additionally supports minimal. Gemini 2.5's
GenerateContent configuration uses numeric `thinkingBudget`. Do not silently
translate an unsupported level or send both budget and level. Supported model
families and values must be validated explicitly. Consult the provider's
[thinking documentation](https://aistudio.google.com/docs/thinking) and the
CLI's [generation settings](https://geminicli.com/docs/cli/generation-settings/).
The current provider thinking page documents Interactions as well; its request
schema is not interchangeable with this CLI's GenerateContent settings.

`init.model` reports the configured CLI model. It is insufficient to prove
which model answered: routing and quota fallback can change the model.
Gemini 0.56.0 includes per-model usage in `result.stats.models`. Preserve that
map and distinguish the requested model from models observed in usage.
Additional helper models can appear there. Thinking configuration is not
echoed in these events: report it as configured, not provider-attested.

## Isolation and permissions

Use an argument array without a shell and send the task through stdin.
Headless Gemini still interprets leading slash commands and `@path` references.
A fixed non-command prefix plus a JSON task envelope with every `@` encoded as
`\u0040` prevents those parser features from interpreting task text. Plain
JSON stringification does not escape `@`.

Per-run settings can use `GEMINI_CLI_SYSTEM_SETTINGS_PATH`; preserve existing
system restrictions and the original system-defaults path. Changing the system
settings path otherwise also changes where defaults are looked up. Reject
conflicting restrictions rather than weakening them. Keep credentials out of
the overlay and out of the repository. Retaining the existing Gemini home
preserves installed authentication without duplicating credential files.

Disable inherited hooks, MCP servers, extensions, skills, and auxiliary agents
for bounded jobs. Use a fresh nonexistent context filename to avoid implicit
memory loading, and disable automatic memory extraction. Restrict core tools
to file reading, directory listing, globbing, and text search, intersecting
existing tool restrictions. Reject inherited custom discovery/call commands:
Gemini can execute discovery commands during startup independently of MCP and
the core-tool allowlist. Also reject custom system-prompt read/write environment
controls. `advanced.ignoreLocalEnv` does **not** disable trusted
`.gemini/.env` files or all home environment files in the inspected version;
fail closed when these would enter an isolated job unless that behavior has
been explicitly designed and verified. The
[configuration reference](https://geminicli.com/docs/reference/configuration/)
describes precedence and environment loading.

Canonicalize the working directory before inspecting its ancestor environment
files. Existing settings must be bounded, regular, strict-JSON files without
environment interpolation; the initial adapter rejects ambiguous configuration
instead of translating it. Authentication and remaining host environment are
retained, so this is a bounded tool configuration, not a hermetic process.

`--approval-mode plan` is a tool approval policy, not an operating-system
sandbox. The parent execution environment remains responsible for filesystem
and network boundaries. An external MCP server executes under its own host
permissions, which do not automatically inherit a desktop chat's sandbox.

Use process-group cancellation and bounded output. The CLI launcher may spawn
another Node process, so terminating only the launcher PID can leave work
running. Treat all generated text and tool output as untrusted task results.

## Packaging

New portable plugins use root `plugin.json` with the Agent Plugins 1.0 schema,
`skills/`, and optional `mcp.json`. OpenAI-specific metadata belongs under
`extensions.com.openai`. A repository marketplace is located at
`.agents/plugins/marketplace.json`. See the official
[plugin packaging guide](https://developers.openai.com/plugins/build/plugins).

The inspected Codex CLI exposes:

```sh
codex plugin marketplace add OWNER/REPOSITORY --ref COMMIT
codex plugin add PLUGIN@MARKETPLACE
```

There is no `codex plugin install` command in that version. Installing a plugin
does not install Gemini, transfer authentication, or deploy execution code to
ChatGPT web. Public-directory distribution is a separate submission workflow.

## Source locations used to verify CLI behavior

Within the Gemini CLI 0.56.0 npm distribution:

- `bundle/docs/cli/generation-settings.md`: model configuration contract.
- `bundle/docs/reference/configuration.md`: settings and environment precedence.
- `bundle/gemini-KK7AERSF.js`: headless slash/at preprocessing and init event.
- `bundle/chunk-7IXYIWSX.js`: `parseAllAtCommands` and `handleAtCommand`.
- `bundle/chunk-KUIZDCN6.js`: settings merge and `findEnvFile`.
- `bundle/chunk-LZUWGCRJ.js`: `ModelConfigService` and `StreamJsonFormatter`.

Bundle chunk names are build-specific. Recheck the installed version before
relying on these implementation details after an upgrade.
