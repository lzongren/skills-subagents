# Private ChatGPT bridge

This optional package exposes bounded Antigravity jobs over MCP stdio. It is
separate from the dependency-free local skill. It serves **one trusted operator**
and one configured workspace; it is not a multi-user execution service.

## Setup

Install the bridge's pinned dependencies from this directory:

```sh
npm ci --ignore-scripts
```

Prepare an isolated task workspace and a private state directory outside it.
Create a current-user-owned configuration file with mode `0600`, also outside the
workspace. All paths below are placeholders that must be replaced locally:

```json
{
  "schemaVersion": 1,
  "backend": "antigravity-cli",
  "executable": "/absolute/path/to/agy",
  "workspaceRoot": "/absolute/task-workspace",
  "stateDir": "/absolute/private/bridge-state",
  "profileDir": "/absolute/private/antigravity-profile",
  "maxConcurrency": 1,
  "maxQueued": 4,
  "maxJobs": 32,
  "retentionMs": 3600000,
  "timeoutMs": 120000,
  "maxPromptBytes": 16384,
  "maxOutputBytes": 262144
}
```

`stateDir` must already exist with mode `0700`. The optional `profileDir` uses the
same [dedicated authentication profile](../README.md#linux-and-wsl-authentication)
as the local adapter. Authenticate directly on the execution host. The bridge
never accepts credentials or executable/profile/workspace paths in tool arguments.
The combined retained-job and output settings must fit a 64 MiB worst-case
encoded journal, including JSON escaping and metadata.

```sh
node /absolute/repository/bridge/server.mjs --config /absolute/private/bridge.json
```

This starts a stdio server, not an HTTP listener. Its stdout is reserved for MCP.
Keep local configuration, state, tokens, prompts and raw results out of Git.

## Connect privately to ChatGPT

Use the official [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
setup. It needs a Platform organization associated with the ChatGPT workspace,
a tunnel ID, and a locally stored runtime key with the required tunnel permissions.
The bridge does not make OpenAI model API calls; this does not waive tunnel
account requirements or establish pricing.

After installing the official tunnel client and creating the private tunnel,
configure its stdio target:

```sh
tunnel-client init --sample sample_mcp_stdio_local \
  --profile gemini-subagents --tunnel-id YOUR_TUNNEL_ID \
  --mcp-command 'node /absolute/repository/bridge/server.mjs --config /absolute/private/bridge.json'
tunnel-client doctor --profile gemini-subagents --explain
tunnel-client run --profile gemini-subagents
```

Store runtime authentication using the tunnel client's supported local setup;
never put keys in this repository or a chat message. Select the tunnel when
creating the private ChatGPT connection. Run only one tunnel client per tunnel
ID. Tunnel stdio shares one server process and does not provide independent
per-user job isolation.

The tunnel connection and an actual ChatGPT tool call are separate validation
steps. Starting this server or passing its offline benchmark does not prove either.
MCP tool activity also does not create a native Codex subagent thread.

## Jobs and retries

- `subagent_submit` accepts an `idempotencyKey` and a task containing only `prompt`,
  exact `model`, and matching `reasoning.level`. It returns a job ID promptly.
- `subagent_status` retrieves a retained job by its returned ID.
- `subagent_cancel` cancels a queued or running job by ID.

Keep the same key when retrying the same submission. A different task with an
existing key is rejected. Job metadata is persisted before provider generation;
restarts never replay jobs automatically. Pending task prompts are memory-only in
the bridge; retained provider results may echo them, and a persistent provider
profile may retain its own history. Results and metadata remain in the private
state directory. Terminal retention
expiry ends the retry guarantee, so a reused expired key can create a new paid job.

A stale `server.lock` prevents startup. Only after establishing that the previous
bridge and its workers have stopped should the operator remove the stale lock.
The next start marks unfinished jobs interrupted with termination unverified.
It never kills a PID read from an old journal or claims a hard crash proved cleanup.

## Execution boundary

The bridge denies provider permission requests and client operations. It preserves
exact model/effort configuration and reports its evidence limits. Output is
untrusted model text. Automatic retries and paid-credit fallback are disabled.

A fixed workspace path is **not an OS sandbox**. A standalone tunnel process does
not inherit Codex's sandbox. Pinned Antigravity tests denied direct and symlinked
reads outside the workspace, but these checks do not prove exhaustive containment.
Use a dedicated execution account or host sandbox for untrusted remote workloads,
and keep private configuration, provider profiles and bridge state outside the
task workspace. See [compatibility boundaries](../docs/compatibility.md).

## Validate

```sh
node bridge/benchmark/offline.mjs
```

Run that command from the repository root. The [acceptance contract](benchmark/contract.md)
was written before implementation. Offline fixture outcomes, live provider calls,
and the actual ChatGPT connection are reported separately.
