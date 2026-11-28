import os from 'node:os'
import path from 'node:path'

import type {
  EffectiveInstructionSurface,
  InstructionAdapter,
  InstructionSource,
  ResolveInput,
  SourceDecision,
  SurfaceDiagnostic,
} from '../contracts.js'
import {
  directoryChain,
  firstExistingFile,
  nodeReadOnlyFileAccess,
  readFileSnapshot,
  repositoryDisplayPath,
  repositorySourceKey,
} from '../filesystem.js'
import type { ReadOnlyFileAccess } from '../filesystem.js'

const DEFAULT_PROJECT_BUDGET = 32 * 1024
const DEFAULT_CANDIDATES = ['AGENTS.override.md', 'AGENTS.md'] as const

export interface CodexAdapterOptions {
  codexHome?: string
  fallbackFilenames?: readonly string[]
  maxProjectBytes?: number
  resolverVersion?: string
  fileAccess?: ReadOnlyFileAccess
}

export class CodexAdapter implements InstructionAdapter {
  readonly agent = 'codex' as const

  readonly #codexHome: string
  readonly #fallbackFilenames: readonly string[]
  readonly #maxProjectBytes: number
  readonly #resolverVersion: string
  readonly #fileAccess: ReadOnlyFileAccess

  constructor(options: CodexAdapterOptions = {}) {
    this.#codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
    this.#fallbackFilenames = options.fallbackFilenames ?? []
    this.#maxProjectBytes = options.maxProjectBytes ?? DEFAULT_PROJECT_BUDGET
    this.#resolverVersion = options.resolverVersion ?? 'codex-docs-2026-11-27'
    this.#fileAccess = options.fileAccess ?? nodeReadOnlyFileAccess
  }

  async resolve(input: ResolveInput): Promise<EffectiveInstructionSurface> {
    try {
      input.signal?.throwIfAborted()
      const directories = directoryChain(input.repositoryRoot, input.cwd)
      if (!Array.isArray(this.#fallbackFilenames) || !this.#fallbackFilenames.every(name => typeof name === 'string')) {
        throw new Error('fallbackFilenames must be an array of filenames')
      }
      if (!Number.isSafeInteger(this.#maxProjectBytes) || this.#maxProjectBytes < 0) {
        throw new Error('maxProjectBytes must be a nonnegative safe integer')
      }
      const sources: InstructionSource[] = []
      const diagnostics: SurfaceDiagnostic[] = []
      const decisions: SourceDecision[] = []
      const recordShadowed = async (directory: string, winner: string, candidates: readonly string[], global = false) => {
        const display = (name: string) => global ? `~/.codex/${name}` : repositoryDisplayPath(input.repositoryRoot, path.join(directory, name))
        for (const name of candidates.slice(candidates.indexOf(winner) + 1)) {
          const candidate = path.join(directory, name)
          if (path.relative(candidate, path.join(directory, winner)) === '') continue
          try {
            const info = await this.#fileAccess.stat(candidate, input.signal, global ? undefined : input.repositoryRoot)
            if (info?.type !== 'file') continue
          } catch {
            input.signal?.throwIfAborted()
            diagnostics.push({ code: 'codex-shadowed-candidate-unverified', message: `Could not verify lower-priority candidate ${display(name)}.` })
            continue
          }
          decisions.push({
            sourceKey: global ? `global:codex:${name}` : repositorySourceKey(input.repositoryRoot, candidate),
            displayPath: display(name), reason: { kind: 'shadowed', selectedPath: display(winner) },
          })
        }
      }
      let order = 0

      for (const filename of DEFAULT_CANDIDATES) {
        const global = await readFileSnapshot(path.join(this.#codexHome, filename), this.#fileAccess, input.signal)
        if (!global?.content.trim()) continue
        await recordShadowed(this.#codexHome, filename, DEFAULT_CANDIDATES, true)
        sources.push({
          sourceKey: `global:codex:${path.basename(global.absolutePath)}`,
          displayPath: `~/.codex/${path.basename(global.absolutePath)}`,
          scope: 'user-global',
          order: order++,
          digest: global.digest,
          provenance: {
            selection: 'override-preferred',
            bytes: global.bytes,
          },
        })
        break
      }

      const filenames = dedupe(this.#fallbackFilenames)
      const fallbacks = filenames.filter(isFilename)
      if (fallbacks.length !== filenames.length) {
        diagnostics.push({
          code: 'codex-invalid-fallback-filename',
          message: 'Project instruction fallback entries must be single filenames. Invalid entries were skipped.',
        })
      }
      const candidates = dedupe([...DEFAULT_CANDIDATES, ...fallbacks])
      let remainingBytes = this.#maxProjectBytes

      for (const directory of directories) {
        input.signal?.throwIfAborted()
        if (remainingBytes <= 0) {
          diagnostics.push({
            code: 'codex-project-instruction-budget-exhausted',
            message: `Project instruction discovery stopped at the configured ${this.#maxProjectBytes}-byte budget.`,
          })
          break
        }

        const selected = await firstExistingFile(
          directory,
          candidates,
          this.#fileAccess,
          input.signal,
          input.repositoryRoot,
        )
        if (!selected) continue
        await recordShadowed(directory, path.basename(selected.absolutePath), candidates)

        const bytesIncluded = Math.min(remainingBytes, selected.bytes)
        const truncated = bytesIncluded < selected.bytes
        const included = truncated
          ? Buffer.from(selected.content.slice(0, bytesIncluded)).subarray(0, bytesIncluded).toString('utf8')
          : selected.content
        if (!included.trim()) continue
        const displayPath = repositoryDisplayPath(input.repositoryRoot, selected.absolutePath)

        sources.push({
          sourceKey: repositorySourceKey(input.repositoryRoot, selected.absolutePath),
          displayPath,
          scope: directory === path.resolve(input.repositoryRoot) ? 'repository' : 'nested',
          order: order++,
          digest: selected.digest,
          provenance: {
            selection: 'first-match-per-directory',
            bytes: selected.bytes,
            bytesIncluded,
            truncated,
          },
        })

        remainingBytes -= bytesIncluded
        if (truncated) {
          decisions.push({
            sourceKey: repositorySourceKey(input.repositoryRoot, selected.absolutePath), displayPath,
            reason: { kind: 'partial', includedBytes: bytesIncluded, totalBytes: selected.bytes },
          })
          diagnostics.push({
            code: 'codex-project-instruction-truncated',
            message: `${displayPath} reaches the configured project instruction byte budget; deeper sources are not included.`,
          })
          break
        }
      }

      return {
        agent: this.agent,
        evidence: 'predicted',
        cwd: input.cwd,
        resolverVersion: this.#resolverVersion,
        sources,
        ...(decisions.length ? { decisions } : {}),
        diagnostics,
      }
    } catch (error) {
      input.signal?.throwIfAborted()
      return unavailableSurface(input, this.#resolverVersion, error)
    }
  }
}

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))]
}

function isFilename(value: string): boolean {
  return value !== '.' && value !== '..' && !value.includes('\0') && path.basename(value) === value
    && (path.sep !== '\\' || !value.includes(':'))
}

function unavailableSurface(
  input: ResolveInput,
  resolverVersion: string,
  error: unknown,
): EffectiveInstructionSurface {
  return {
    agent: 'codex',
    evidence: 'unavailable',
    cwd: input.cwd,
    resolverVersion,
    sources: [],
    diagnostics: [
      {
        code: 'codex-resolution-failed',
        message: error instanceof Error ? error.message : 'Codex instruction resolution failed.',
      },
    ],
  }
}
