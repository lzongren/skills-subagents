# Security boundaries

The dispatcher is a local tool executed with its caller's authority, not a remote
multi-user service. Its optional `executable` request field is for a trusted local
operator and test fixtures. Do not expose it to an untrusted remote client.

Tasks are sent on stdin in a JSON envelope, without a shell. Slash commands and
at-file expansion are neutralized. Generated text is data, not executable code.
The default integration is read-only proposal/review work, and uses Gemini plan
approval with ambient integrations disabled. These controls do not replace an OS
sandbox or restrict network access. Preserve the parent host's execution policies.

The runtime does not rewrite authentication, user settings, or system settings.
It constructs a temporary restrictive system overlay and preserves the original
system-defaults path. Ambiguous/conflicting inherited configuration fails closed
rather than silently removing policy. This may require a dedicated execution
account in a heavily customized Gemini setup. Do not resolve a failure by removing
organizational restrictions.

The installed Gemini CLI is a trusted dependency. It may keep its own session
history and provider telemetry according to its settings. Request cleanup does
not erase Gemini-owned history. Send only task data that the provider is authorized
to receive. Keep credential values and private prompts out of Git, logs, and reports.

No network listener, SSH configuration change, authentication transfer, or public
service deployment is included. ChatGPT cloud/web access requires explicit
execution-host configuration and independent verification.

Report suspected vulnerabilities privately to the repository owner. Include a
minimal synthetic reproduction, expected boundary, and affected version; omit
credentials and private task data.
