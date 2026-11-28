# Security Policy

## Supported versions

Sightline provides security fixes for its latest published release line and the current default branch when practical. The transition to 0.2.x takes effect when 0.2.0 is published.

| Version | Supported |
| --- | --- |
| latest `0.2.x` | From the publication of 0.2.0 |
| latest `0.1.x` | Until the publication of 0.2.0 |
| older prerelease snapshots | No guarantee |

## Reporting a vulnerability

Please do not publish exploit details, credentials, private workspace paths, or sensitive session material in a public issue.

Use GitHub's [private vulnerability reporting form](https://github.com/Charlie-Wang-03/dsh-sightline/security/advisories/new).

If private reporting is temporarily unavailable, open a minimal public issue asking the maintainer for a private reporting channel. Do not include sensitive reproduction details in that issue.

A useful report includes:

- affected Sightline version or commit;
- DeepSeek Harness version;
- operating system;
- a minimal reproduction;
- expected versus observed behavior;
- impact and the security boundary you believe is crossed.

## Security boundaries

Sightline is a read-only inspection plugin:

- core operation does not require a Sightline-owned network service;
- Sightline does not edit workspace instruction files;
- hosted filesystem discovery uses the public DSH `ctx.fs` capability;
- DSH runtime evidence is labelled `Observed` only when authoritative session provenance is available;
- missing or incompatible evidence fails closed as `Unavailable` / `Unknown` rather than being guessed.

Sightline does **not** provide or replace:

- the DeepSeek Harness sandbox, authentication, authorization, or permission system;
- isolation between a compromised Harness runtime and the host machine;
- protection against malicious dependencies or install-time scripts outside Sightline's runtime;
- guarantees that a model follows an instruction merely because the instruction is visible;
- security guarantees for Codex, Claude Code, or DeepSeek Harness themselves.

When Sightline runs as a DSH tool, its model-facing projection is handled by the model/provider configured for that DSH session like other tool output. Sightline itself does not make an additional network request for that projection.

The dedicated DSH Web ToolView intentionally receives the fuller canonical report through DSH presentation metadata. It may display the absolute session `cwd` and full diagnostic messages. Anyone who can view that DSH Web session may therefore see those details; access to that UI is governed by DeepSeek Harness Web access controls, not by Sightline.

See `docs/PRODUCT_CONTRACT.md` for the exact privacy contract.

## Upstream issues

If a report is caused by DeepSeek Harness or another dependency rather than Sightline, we may redirect it upstream after confirming that no Sightline-specific exposure remains.
