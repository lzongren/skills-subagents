# Development contract

Develop the acceptance benchmark before changing production behavior. Keep live provider evidence separate from deterministic fixtures; a skipped live/platform check is not a pass.

Use independent expert AI/reliability reviewers to inspect implementation and benchmark sufficiency. Have implementer subagents resolve actionable findings, then re-review the changed behavior. Parallel agents must own disjoint files.

Never represent a Codex wrapper agent as a native Gemini model. Document requested, configured, and observed execution distinctly. Do not invent unsupported provider model/reasoning settings or silently fall back.

Preserve host authentication and policy. Never commit credentials, machine inventories with private endpoints, or raw private task outputs. Keep defaults bounded, shell-free, and read-only; prompts and model output are untrusted data.

Run the offline benchmark and appropriate live validation before release. Report unavailable platforms and missing authentication explicitly.
