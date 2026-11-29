<p align="right">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

# Sightline

**Same repo. Different agents. Different rules.**

See which workspace instruction sources DeepSeek Harness actually loaded — and which Codex and Claude Code would load — for the same repository and working directory.

**New in 0.2.0** — Compare two directories in the Web panel or chat and see why a file was skipped, partially loaded or deferred.

## Why Sightline

A repository can contain `AGENTS.md`, `CLAUDE.md`, nested instructions, user-global instructions, and Claude rules at the same time. DeepSeek Harness, Codex, and Claude Code do not discover those sources identically.

That means one workspace can silently present different instruction surfaces to different coding agents.

Sightline turns that hidden difference into one compact comparison.

## What you see

```text
Same repo. Different agents. Different rules.

                    DSH        Codex       Claude
                  Observed    Predicted    Predicted
AGENTS.md             ●           ●
CLAUDE.md              ●                       ●
packages/api/AGENTS.md ●           ●
.claude/rules/always.md                         ●
```

In the Web panel, each agent's column header tells you where its evidence comes from. Each file cell tells you whether it is loaded, not loaded, or has an unknown load status. When comparing directories, the panel shows changes first. Expand **Current directory matrix** to inspect individual files in the starting directory.

In 0.2.0, both the panel and the DSH tool answer name the file Codex selected over a lower-priority candidate, show included and total bytes for a truncated source, and identify each Claude rule awaiting a matching file read. A deferred rule gets its own row even if no agent currently loads it.

The panel also shows each agent's sequence when shared sources appear in different orders. DSH's sequence follows visible session transitions. For custom Codex fallback files and byte budgets, see [host settings](docs/DSH_HOST_TOOL.md#codex-prediction-settings).

| Agent | Evidence |
| --- | --- |
| DeepSeek Harness | **Observed** from the live DSH Session's durable typed instruction provenance when available |
| Codex | **Predicted** from documented discovery rules and local files |
| Claude Code | **Predicted** from documented memory/rules semantics and local files |

Sightline never presents a prediction as observed runtime fact.

## Install

Sightline 0.2.1 supports DSH `0.1.1-rc.2` and `0.2.2-rc.5`. The latter requires Node.js 24.9 or later. Download the [installation package](https://github.com/Charlie-Wang-03/dsh-sightline/releases/download/v0.2.1/dsh-sightline-0.2.1.tgz) and [SHA256SUMS](https://github.com/Charlie-Wang-03/dsh-sightline/releases/download/v0.2.1/SHA256SUMS) into the same directory.

From that directory, verify the package before installing. On Linux, run `sha256sum -c SHA256SUMS`. On macOS, run `shasum -a 256 -c SHA256SUMS`. In PowerShell, run `Get-FileHash ./dsh-sightline-0.2.1.tgz -Algorithm SHA256` and compare the hash with the one in `SHA256SUMS`.

When the hashes match, install the package and start DSH Web:

```sh
dsh plugin --profile web add ./dsh-sightline-0.2.1.tgz
dsh web
```

## Use

Choose a directory in your Git repository and ask:

```text
Use Sightline to show which instruction files apply in this directory.
```

The panel shows one row per instruction source, with a column for each agent. If installation reports a peer dependency warning, see the [installation check](docs/PACKAGING.md#host-peer-dependency-notice).

Sightline resolves all three views against the same live Session `cwd` and repository root.

In DSH Web `0.2.2-rc.5`, expand the completed turn's **Completed in …** row, then **Called tools** to open the Sightline panel. The same controls show the saved report after a refresh.

With Sightline installed, ask “Use Sightline to compare this directory with `packages/api`.” The tool accepts `{"compareTo":"packages/api"}`, with the target relative to the repository root. Use `.` for the root. The panel and tool answer show changes in presence and relative order for each agent. A different directory has no DSH observation from the current session. See [directory comparisons](docs/DSH_HOST_TOOL.md#compare-two-directories).

## What Sightline does

1. **Discover** relevant instruction sources.
2. **Resolve** one effective surface per supported agent.
3. **Compare** the surfaces with deterministic structural rules.
4. **Visualize** agreement, divergence, and unknown states in DSH.

The first release intentionally does **not** lint instruction quality, rewrite files, synchronize agents, infer semantic contradictions with an LLM, optimize token use, or claim that a model followed an instruction.

## Architecture

```text
live DSH tool call + workspace
            |
            +---- exec.agent.session ----> DSH adapter ------ Observed ----+
            |                                                              |
            +---- ctx.fs ---------------> Codex adapter ---- Predicted ----+--> canonical report
            |                                                              |
            +---- ctx.fs ---------------> Claude adapter --- Predicted ----+
                                                                           |
                                                                           +--> model-facing projection
                                                                           +--> DSH Web ToolView
```

Agent-specific discovery semantics stay behind adapters. The comparison layer is pure and agent-agnostic. Hosted filesystem discovery uses the public DSH `ctx.fs` capability; standalone resolver use defaults to a minimal read-only Node filesystem adapter.

## Privacy and trust boundary

Sightline is local-first and read-only, but "local-first" does not mean that every DSH tool result stays on the machine.

- Sightline itself makes no additional network request to a Sightline-owned service.
- Sightline does not modify instruction files.
- The full canonical report is retained as DSH tool metadata for the Web ToolView and replay; it includes workspace identity such as `repositoryRoot` / `cwd`, and the ToolView may display the absolute session `cwd` and full diagnostic messages. Anyone who can view that DSH Web session can see those details, subject to DSH Web access controls.
- The model-facing projection includes source identities, evidence labels, presence states, per-file selection and byte-coverage details, and diagnostic codes. It omits absolute workspace paths and full diagnostic messages by default.
- That model-facing projection is handled by the model/provider configured for the current DSH session like other DSH tool output.
- Sightline does not send instruction file bodies to a Sightline-owned service.

See [`docs/PRODUCT_CONTRACT.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/PRODUCT_CONTRACT.md) and [`SECURITY.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/SECURITY.md) for the complete boundary.

## Compatibility

Sightline 0.2.1 supports these host versions.

- DeepSeek Harness `0.1.1-rc.2`;
- DeepSeek Harness `0.2.2-rc.5` with Node `>=24.9.0`;
- Node `^22.19.0 || >=24.0.0` for the older host;
- pnpm `11.7.0`.

DSH is a developer preview. Sightline therefore makes a tested-version claim rather than promising broad compatibility with unverified DSH releases.

Codex and Claude Code adapters similarly carry explicit compatibility identities. Claude path-scoped rules are detected but conservatively deferred when `cwd` alone is insufficient to prove that the rule is active.

See [`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md).

## Verification

Current automated coverage includes:

- package/bundle/client surface tests;
- Codex global, project, nested, override, fallback, and budget behavior;
- Claude user/project memory and always-loaded rule behavior;
- fail-closed handling of path-scoped Claude rules;
- DSH durable provenance folding and incompatible-source handling;
- real DSH `ToolRuntime + SessionStore + dsh-fs-local` host integration;
- canonical three-column report generation;
- clean-profile packed-artifact installation and export resolution;
- browser ToolView registration/render smoke tests;
- Windows/POSIX path normalization.

Run the local gate with:

```sh
pnpm run check
```

For the opt-in check against three real CLIs, run `pnpm run check:runtime` from the development checkout. See the [fixture and prerequisites](docs/COMPATIBILITY.md#isolated-cli-check).

## Documentation

| Document | Purpose |
| --- | --- |
| [`docs/PRODUCT_CONTRACT.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/PRODUCT_CONTRACT.md) | v0.1 product, evidence, privacy, and non-goal contract |
| [`docs/ARCHITECTURE.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/ARCHITECTURE.md) | system boundaries and data model |
| [`docs/DSH_RUNTIME_SEAM.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/DSH_RUNTIME_SEAM.md) | authoritative DSH provenance seam |
| [`docs/DSH_HOST_TOOL.md`](docs/DSH_HOST_TOOL.md) | live-session ownership and filesystem binding |
| [`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md) | resolver/runtime compatibility identities |
| [`docs/PACKAGING.md`](docs/PACKAGING.md) | npm/bundle packaging and clean-profile validation |
| [`docs/RELEASE_CHECKLIST.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/RELEASE_CHECKLIST.md) | public v0.1 release gates |

## Contributing

Issues and focused pull requests are welcome. Read [`CONTRIBUTING.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/CONTRIBUTING.md) and [`AGENTS.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/AGENTS.md) before making non-trivial changes.

Security-sensitive reports should follow [`SECURITY.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/SECURITY.md).

## License

MIT. See [`LICENSE`](LICENSE).

## Project relationship

Sightline is an independent community project for the DeepSeek Harness ecosystem. It is not an official DeepSeek product and is not endorsed by DeepSeek unless explicitly stated by DeepSeek.
