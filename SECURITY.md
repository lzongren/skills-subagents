# Security boundaries

The dispatcher is a local tool executed with its caller's authority, not a remote
multi-user service. Its optional `executable` request field is for a trusted local
operator and test fixtures. Do not expose it to an untrusted remote client.

Tasks are sent on stdin in a JSON envelope, without a shell. Slash commands and
at-file expansion are neutralized. Generated text is data, not executable code.
The default integration is read-only proposal/review work, and uses Gemini plan
approval with ambient integrations disabled. These controls do not replace an OS
sandbox or restrict network access. Preserve the parent host's execution policies.

The legacy Gemini backend constructs a temporary restrictive system overlay and
preserves the original system-defaults path. The Antigravity backend uses a private
temporary profile or a validated dedicated persistent profile, existing host authentication, no client tools, and denied
permission callbacks. It refuses executable workspace customizations that could
run before the agent task. The upstream customization-disable flag alone does
not suppress hooks; this was verified with synthetic canaries. Native Antigravity
file reads do not pass through ACP client filesystem callbacks. Neither backend
rewrites authentication or host policy; the provider may perform its own normal
cache/authentication operations. Ambiguous/conflicting inherited configuration fails closed
rather than silently removing policy. This may require a dedicated execution
account in a heavily customized Gemini setup. Do not resolve a failure by removing
organizational restrictions.

The installed provider CLI is a trusted dependency. It may keep its own session
history and provider telemetry according to its settings. Request cleanup does
not erase Gemini-owned history. Send only task data that the provider is authorized
to receive. Keep credential values and private prompts out of Git and public logs
or reports. Retained private provider results may repeat task content.

The optional MCP bridge exposes a fixed operator-configured workspace to one
trusted operator. It accepts no remote executable or filesystem-path overrides.
Its private journal retains bounded job results and idempotency metadata; original
pending prompts are memory-only in the bridge. Keep its configuration, state and
provider profile outside the workspace. Native reads depend on pinned provider
permission checks; a standalone tunnel process does not inherit Codex's OS sandbox.
Use an isolated execution context for untrusted remote workloads. A retained key
prevents duplicate dispatch only until its documented retention expires. Interrupted
jobs are never replayed automatically.

No network listener, SSH configuration change, authentication transfer, or public
service deployment is included. ChatGPT cloud/web access requires explicit
execution-host configuration and independent verification.

Report suspected vulnerabilities privately to the repository owner. Include a
minimal synthetic reproduction, expected boundary, and affected version; omit
credentials and private task data.
