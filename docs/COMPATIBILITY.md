# Resolver compatibility notes

Sightline's adapters make their evidence boundary explicit so a prediction is never mistaken for runtime observation.

## Codex

Compatibility identity: `codex-docs-2026-11-27`.

Rechecked on 2026-11-27 against the [Codex instruction guide](https://developers.openai.com/codex/guides/agents-md/) and the [project resolver](https://github.com/openai/codex/blob/main/codex-rs/core/src/agents_md.rs). Global selection uses the first nonblank candidate. Project selection first picks a file by name in each directory. Only a nonblank prefix within the remaining UTF-8 byte budget contributes a source or consumes bytes. Configured fallback entries must be single filenames.

Authority reviewed on 2026-08-23:

- OpenAI, **Unrolling the Codex agent loop**: <https://openai.com/index/unrolling-the-codex-agent-loop/>

Implemented in the first core milestone:

- user-global instruction discovery under `$CODEX_HOME`;
- repository-root through `cwd` directory traversal;
- `AGENTS.override.md` preference over `AGENTS.md` within a directory;
- caller-supplied `project_doc_fallback_filenames` equivalents;
- a configurable project instruction byte budget, defaulting to the documented 32 KiB;
- deterministic source ordering and content digests;
- filesystem access through an injectable read-only capability (Node by default outside DSH; DSH `ctx.fs` when hosted by Harness).

Current limitation:

- The standalone adapter accepts `fallbackFilenames` and `maxProjectBytes`. The DSH plugin exposes the same settings as `codexFallbackFilenames` and `codexMaxProjectBytes`. Set them explicitly when your Codex configuration differs from the defaults. See the [host configuration example](DSH_HOST_TOOL.md#codex-prediction-settings).

## Claude Code

Compatibility identity: `claude-2.1.291-2026-11-28`.

The repository-bounded prediction assumes project and local settings are enabled. From the repository root through cwd, each directory contributes `CLAUDE.md`, `.claude/CLAUDE.md`, unscoped rules under `.claude/rules/`, then `CLAUDE.local.md`. Empty and whitespace-only files contribute no source. These behaviors were checked against startup requests from Claude Code 2.1.291 on Windows on 2026-11-28. See the [Claude Code memory guide](https://code.claude.com/docs/en/memory).

Authority reviewed on 2026-08-23:

- Anthropic, **Give Claude context: CLAUDE.md and better prompts**: <https://support.claude.com/en/articles/14553240-give-claude-context-claude-md-and-better-prompts>
- Anthropic, **Steering Claude Code: when to use CLAUDE.md, skills, hooks, rules, subagents and more**: <https://claude.com/blog/steering-claude-code-skills-hooks-rules-subagents-and-more>

Implemented in the first core milestone:

- `~/.claude/CLAUDE.md` user memory;
- repository-root through `cwd` `CLAUDE.md` layering;
- recursively discovered unscoped `.claude/rules/**/*.md` rules;
- deterministic source ordering and content digests;
- filesystem access through the same injectable read-only capability as Codex.

Important limitation:

- Claude path-scoped rules are activated when matching files are read, not merely from the session `cwd`. A cwd-only Sightline query therefore does **not** label such rules effective. They are detected, excluded from the effective surface, and reported with `claude-path-scoped-rules-deferred` instead of being guessed.
- Each identified path-scoped rule gets a row with Claude presence `unknown` and a deferred explanation, including rules absent from every effective source list.
- User rules, imports, setting-source exclusions and version-dependent `AGENTS.md` loading fall outside this prediction.

## DeepSeek Harness

Compatibility identity: `dsh-session-agent-instructions@0.1.1-rc.2+0.2.2-rc.5`.

On DSH `0.2.2-rc.5`, Sightline reads the public `ctx.sessionQuery.readSurface(session.id)` snapshot. The snapshot must match both the live session ID and its working directory. A missing service or unreadable snapshot leaves DSH evidence unavailable. Shared agents-home instructions and DSH-home instructions both use the user-global namespace.

Legacy session API verified on 2026-08-24 against upstream commit `b150a551b8d465e31e418e1b2eaf5e79bbb7d28e`:

- the public `Agent` handle exposes its live `session`;
- the Session log is the append-only source of truth;
- `session/event` is the post-commit append observer feed;
- `dsh-agent-instructions` records typed `agent-instructions` sources in durable `user/message` events;
- `session.surface.nodes` identifies the current model-visible surface;
- `ToolRunContext.agent` binds a tool invocation to its owning agent/session;
- `@deepseek-ai/dsh-fs` defines the public `ctx.fs` filesystem capability with `resolve`, `stat`, `readText`, and `listDir` read primitives;
- `@deepseek-ai/dsh-fs-local` is the published local provider used by first-party compositions and by Sightline's focused host integration test.

`DshObservedAdapter` folds durable provenance and may return **observed** when the requested cwd matches the live Session and typed instruction provenance is present.

The DSH host plugin injects both `tools` and `fs`. Its repository-root probes and Codex/Claude predicted reads are adapted through `ctx.fs`, rather than directly opening host paths with Node `fs`. This keeps hosted Sightline in the same filesystem execution world as the Harness composition while the standalone core remains DSH-independent.

The current Session surface must contain a compatible, visible typed instruction source. Historical messages outside it cannot establish or invalidate the observed result. Both the default and custom DSH home use the user-global namespace.

The observed adapter consumes a structural subset of the public Session handle instead of importing the internal `AgentInstructionSource` declaration from `@deepseek-ai/dsh-agent-instructions/src/state.ts`; that interface is not re-exported from the plugin root. See [`DSH_RUNTIME_SEAM.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/DSH_RUNTIME_SEAM.md) for the evidence chain and fold contract, and [`DSH_HOST_TOOL.md`](DSH_HOST_TOOL.md) for host/tool plus filesystem-capability binding.

## Isolated CLI check

Run `pnpm run check:runtime` from a development checkout with its dependencies installed. This opt-in command builds Sightline, prints the CLI versions and exits with a failure if a fixture assertion fails. It is separate from the normal test suite.

- Install Git, Codex CLI and Claude Code. The runner uses `codex` on PATH. For Claude it uses `claude` on POSIX and the native binary in the user's npm installation on Windows. Set `SIGHTLINE_CODEX_BIN` or `SIGHTLINE_CLAUDE_BIN` to an executable path for other layouts (use native executables on Windows).
- Provide a built DeepSeek Harness checkout with `apps/cli/lib/bin.js` and `packages/test-support/llm-mock-server/lib/index.js`. The default is the sibling directory `../deepseek-harness`. Set `SIGHTLINE_DSH_ROOT` to select a different checkout.
- The runner creates a temporary Git repository and private CLI homes, runs the CLIs sequentially, and removes its fixture afterward. Codex renders its local prompt input. Claude and DSH send synthetic requests to loopback responders using fixture credentials.
- Seven Codex cases check precedence and UTF-8 budget boundaries. Claude startup markers check memory and rule order. Two DSH sessions exercise the actual tool response for all three file explanations and verify the observed column after a fixture edit. The second call also compares the package directory to the root and checks the target's DSH evidence and the removal of package-specific sources.
