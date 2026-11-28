import os from 'node:os'
import path from 'node:path'

import type {
  EffectiveInstructionSurface,
  InstructionAdapter,
  InstructionSource,
  ResolveInput,
  ScopeKind,
  SourceDecision,
  SurfaceDiagnostic,
} from '../contracts.js'
import {
  directoryChain,
  listMarkdownFilesRecursively,
  nodeReadOnlyFileAccess,
  readFileSnapshot,
  repositoryDisplayPath,
  repositorySourceKey,
} from '../filesystem.js'
import type { ReadOnlyFileAccess } from '../filesystem.js'

export interface ClaudeCodeAdapterOptions {
  claudeHome?: string
  resolverVersion?: string
  fileAccess?: ReadOnlyFileAccess
}

export class ClaudeCodeAdapter implements InstructionAdapter {
  readonly agent = 'claude-code' as const

  readonly #claudeHome: string
  readonly #resolverVersion: string
  readonly #fileAccess: ReadOnlyFileAccess

  constructor(options: ClaudeCodeAdapterOptions = {}) {
    this.#claudeHome = options.claudeHome ?? path.join(os.homedir(), '.claude')
    this.#resolverVersion = options.resolverVersion ?? 'claude-2.1.291-2026-11-28'
    this.#fileAccess = options.fileAccess ?? nodeReadOnlyFileAccess
  }

  async resolve(input: ResolveInput): Promise<EffectiveInstructionSurface> {
    try {
      input.signal?.throwIfAborted()
      const directories = directoryChain(input.repositoryRoot, input.cwd)
      const sources: InstructionSource[] = []
      const diagnostics: SurfaceDiagnostic[] = []

      const global = await readFileSnapshot(
        path.join(this.#claudeHome, 'CLAUDE.md'),
        this.#fileAccess,
        input.signal,
      )
      if (global?.content.trim()) {
        sources.push({
          sourceKey: 'global:claude-code:CLAUDE.md',
          displayPath: '~/.claude/CLAUDE.md',
          scope: 'user-global',
          order: sources.length,
          digest: global.digest,
          provenance: { loading: 'session-start' },
        })
      }

      const loaded = new Set<string>()
      const deferred = new Map<string, SourceDecision>()
      const addProjectFile = async (absolutePath: string, scope: ScopeKind) => {
        const sourceKey = repositorySourceKey(input.repositoryRoot, absolutePath)
        if (loaded.has(sourceKey)) return
        const snapshot = await readFileSnapshot(
          absolutePath,
          this.#fileAccess,
          input.signal,
          input.repositoryRoot,
        )
        if (!snapshot?.content.trim()) return

        if (scope === 'rule' && hasPathScope(snapshot.content)) {
          deferred.set(sourceKey, {
            sourceKey, displayPath: repositoryDisplayPath(input.repositoryRoot, absolutePath),
            reason: { kind: 'deferred' },
          })
          return
        }

        loaded.add(sourceKey)
        deferred.delete(sourceKey)
        sources.push({
          sourceKey,
          displayPath: repositoryDisplayPath(input.repositoryRoot, absolutePath),
          scope,
          order: sources.length,
          digest: snapshot.digest,
          provenance: { loading: scope === 'rule' ? 'always-loaded-rule' : 'cwd-ancestor-session-start' },
        })
      }

      for (const directory of directories) {
        const scope = directory === directories[0] ? 'repository' : 'nested'
        await addProjectFile(path.join(directory, 'CLAUDE.md'), scope)
        const configDir = path.join(directory, '.claude')
        const configInfo = await this.#fileAccess.stat(configDir, input.signal, input.repositoryRoot)
        if (configInfo?.type === 'directory') {
          await addProjectFile(path.join(configDir, 'CLAUDE.md'), scope)
          const rulePaths = await listMarkdownFilesRecursively(
            path.join(configDir, 'rules'), this.#fileAccess, input.signal, input.repositoryRoot,
          )
          for (const rulePath of rulePaths) await addProjectFile(rulePath, 'rule')
        }
        await addProjectFile(path.join(directory, 'CLAUDE.local.md'), 'local-overlay')
      }

      if (deferred.size > 0) {
        diagnostics.push({
          code: 'claude-path-scoped-rules-deferred',
          message:
            `${deferred.size} path-scoped Claude rule(s) were discovered but are not labelled effective from cwd alone; ` +
            'Claude loads them when matching files are read.',
        })
      }

      return {
        agent: this.agent,
        evidence: 'predicted',
        cwd: input.cwd,
        resolverVersion: this.#resolverVersion,
        sources,
        ...(deferred.size ? { uncertainSourceKeys: [...deferred.keys()], decisions: [...deferred.values()] } : {}),
        diagnostics,
      }
    } catch (error) {
      input.signal?.throwIfAborted()
      return unavailableSurface(input, this.#resolverVersion, error)
    }
  }
}

function hasPathScope(content: string): boolean {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)
  return match !== null && /^(?:paths|"paths"|'paths')[ \t]*:/m.test(match[1] ?? '')
}

function unavailableSurface(
  input: ResolveInput,
  resolverVersion: string,
  error: unknown,
): EffectiveInstructionSurface {
  return {
    agent: 'claude-code',
    evidence: 'unavailable',
    cwd: input.cwd,
    resolverVersion,
    sources: [],
    diagnostics: [
      {
        code: 'claude-resolution-failed',
        message: error instanceof Error ? error.message : 'Claude Code instruction resolution failed.',
      },
    ],
  }
}
