import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import path from 'node:path'

import { ClaudeCodeAdapter } from '../adapters/claude-code.js'
import { CodexAdapter } from '../adapters/codex.js'
import { DshObservedAdapter } from '../adapters/dsh.js'
import type { DshObservedAdapterOptions } from '../adapters/dsh.js'
import { AGENT_ORDER } from '../compare.js'
import { compareDirectoryReports } from '../compare-directories.js'
import type { AgentPresence, SightlineReport } from '../contracts.js'
import { directoryChain, isWithinRepository, nodeReadOnlyFileAccess } from '../filesystem.js'
import type { ReadOnlyFileAccess } from '../filesystem.js'
import { buildSightlineReport } from '../report.js'
import { createDshReadOnlyFileAccess } from './dsh-file-access.js'

export const name = 'dsh-sightline'
export const inject = ['tools', 'fs']

export interface SightlineToolOptions {
  codexHome?: string
  codexFallbackFilenames?: readonly string[]
  codexMaxProjectBytes?: number
  claudeHome?: string
  projectRootMarkers?: readonly string[]
}

const DEFAULT_PROJECT_ROOT_MARKERS = ['.git'] as const
const INCOMPATIBLE_OUTPUT_MESSAGE =
  'Sightline report unavailable: the stored tool value does not match the current report shape.'

/** Register the model-facing Sightline surface in DSH. */
export function apply(ctx: Context, options: SightlineToolOptions = {}): void {
  ctx.tools.register(createSightlineTool(options, createDshReadOnlyFileAccess(ctx.fs), async id => {
    const query: { readSurface: NonNullable<DshObservedAdapterOptions['readSurface']> } | undefined = ctx.get('sessionQuery')
    if (!query) throw new Error('The DSH sessionQuery service is unavailable.')
    return query.readSurface(id)
  }))
}

/** Exported for focused host integration tests and standalone embedding. */
export function createSightlineTool(
  options: SightlineToolOptions = {},
  fileAccess: ReadOnlyFileAccess = nodeReadOnlyFileAccess,
  readSurface?: DshObservedAdapterOptions['readSurface'],
): ToolDefinition {
  return {
    name: 'sightline',
    description:
      'Compare the effective workspace instruction surfaces of DeepSeek Harness, Codex, and Claude Code for this live session.',
    parameters: {
      type: 'object',
      properties: {
        compareTo: { type: 'string', description: 'Optional directory relative to the repository root (use "." for root). Compare the current session directory to it.' },
      },
    },
    output: {
      schema: {},
      render: (_args, value) => [
        {
          type: 'text',
          text: formatSightlineToolValue(value),
        },
      ],
      // Persist the same canonical report as replayable presentation metadata.
      // The browser client reads this structured value directly instead of
      // reparsing the lossy model-facing Markdown projection.
      presentationMeta: (_args, value) => value,
    },
    isConcurrencySafe: validToolArgs,
    async execute(args, exec) {
      exec.signal.throwIfAborted()

      if (!validToolArgs(args)) throw new Error('Sightline expects an object with an optional compareTo string.')

      if (exec.agent === undefined) {
        throw new Error('Sightline requires an agent-owned DSH tool execution.')
      }

      const cwd = exec.agent.session.header.cwd
      if (cwd === undefined) {
        throw new Error('Sightline requires the live DSH Session to expose a cwd.')
      }

      const repositoryRoot = await findRepositoryRoot(
        cwd,
        options.projectRootMarkers ?? DEFAULT_PROJECT_ROOT_MARKERS,
        exec.signal,
        fileAccess,
      )
      exec.signal.throwIfAborted()

      const target = args.compareTo === undefined ? undefined : await comparisonTarget(
        args.compareTo, repositoryRoot, options.projectRootMarkers ?? DEFAULT_PROJECT_ROOT_MARKERS, fileAccess, exec.signal,
      )
      const adapters = [
        new DshObservedAdapter({ getSession: () => exec.agent?.session, ...(readSurface && { readSurface }) }),
        new CodexAdapter({
          ...(options.codexHome === undefined ? {} : { codexHome: options.codexHome }),
          ...(options.codexFallbackFilenames === undefined ? {} : { fallbackFilenames: options.codexFallbackFilenames }),
          ...(options.codexMaxProjectBytes === undefined ? {} : { maxProjectBytes: options.codexMaxProjectBytes }),
          fileAccess,
        }),
        new ClaudeCodeAdapter({
          ...(options.claudeHome === undefined ? {} : { claudeHome: options.claudeHome }),
          fileAccess,
        }),
      ]
      const resolve = (directory: string) => buildSightlineReport(adapters, { repositoryRoot, cwd: directory, signal: exec.signal })
      const report = await resolve(cwd)
      if (target !== undefined) {
        const other = target === path.resolve(cwd) ? report : await resolve(target)
        report.directoryComparison = compareDirectoryReports(report, other)
      }
      exec.signal.throwIfAborted()

      return JSON.parse(JSON.stringify(report))
    },
  }
}

function validToolArgs(args: unknown): args is { compareTo?: string } {
  return isRecord(args) && (args.compareTo === undefined || typeof args.compareTo === 'string')
}

async function comparisonTarget(
  requested: string, root: string, markers: readonly string[], fs: ReadOnlyFileAccess, signal: AbortSignal,
): Promise<string> {
  if (!requested.trim() || path.win32.parse(requested).root || path.posix.isAbsolute(requested) || requested.includes('\0')) {
    throw Error('compareTo must be a directory relative to the repository root.')
  }
  let target = path.resolve(root, requested)
  if (!isWithinRepository(root, target)) throw Error('compareTo is outside the repository.')
  try {
    if ((await fs.stat(target, signal, root))?.type !== 'directory') throw Error()
    if (fs.canonicalPath) {
      const canonicalRoot = await fs.canonicalPath(root, root, signal)
      const canonicalTarget = await fs.canonicalPath(target, root, signal)
      if (!isWithinRepository(canonicalRoot, canonicalTarget)) throw Error()
      target = path.resolve(root, path.relative(canonicalRoot, canonicalTarget))
    }
    for (const directory of directoryChain(root, target).slice(1)) {
      for (const marker of markers) {
        if (await fs.stat(path.join(directory, marker), signal, root)) throw Error()
      }
    }
  } catch {
    signal.throwIfAborted()
    throw Error('compareTo must name an accessible directory in the same repository.')
  }
  return target
}

/**
 * Match DSH's default project-root behavior without importing an internal
 * instruction-discovery implementation: walk upward to the first marker and
 * fall back to cwd when none exists.
 */
export async function findRepositoryRoot(
  cwd: string,
  markers: readonly string[] = DEFAULT_PROJECT_ROOT_MARKERS,
  signal?: AbortSignal,
  fileAccess: ReadOnlyFileAccess = nodeReadOnlyFileAccess,
): Promise<string> {
  const resolvedCwd = path.resolve(cwd)
  let current = resolvedCwd

  for (;;) {
    signal?.throwIfAborted()
    for (const marker of markers) {
      const info = await fileAccess.stat(path.join(current, marker), signal)
      if (info !== undefined) return current
    }

    const parent = path.dirname(current)
    if (parent === current) return resolvedCwd
    current = parent
  }
}

/**
 * Compact model-facing rendering of the canonical report.
 *
 * Keep this intentionally narrower than presentationMeta: absolute workspace
 * paths and full diagnostic messages can contain host-specific/private detail,
 * while the DSH Web ToolView may still consume the full local canonical report.
 */
export function formatSightlineReportMarkdown(report: SightlineReport): string {
  const labels = {
    dsh: `DSH (${evidenceLabel(report.surfaces.dsh.evidence)})`,
    codex: `Codex (${evidenceLabel(report.surfaces.codex.evidence)})`,
    claude: `Claude (${evidenceLabel(report.surfaces['claude-code'].evidence)})`,
  }

  const lines = [
    'Same repo. Different agents. Different rules.',
    '',
    `| Source | ${labels.dsh} | ${labels.codex} | ${labels.claude} |`,
    '| --- | --- | --- | --- |',
  ]

  if (report.divergences.length === 0) {
    lines.push('', 'No instruction sources established.')
  } else {
    for (const row of report.divergences) {
      const entries = new Map(row.byAgent.map(entry => [entry.agent, entry]))
      const cells = AGENT_ORDER.map(agent => formatCell(entries.get(agent)))
      lines.push(
        `| ${modelPath(row.displayPath)} | ${cells.join(' | ')} |`,
      )
    }
  }

  const diagnostics = AGENT_ORDER.flatMap((agent) =>
    report.surfaces[agent].diagnostics.map((diagnostic) => `${agent}: ${diagnostic.code}`),
  )
  if (diagnostics.length > 0) {
    lines.push('', 'Diagnostics:', ...diagnostics.map((diagnostic) => `- ${diagnostic}`))
  }

  const diff = report.directoryComparison
  if (diff) {
    lines.push('', `## Directory comparison: ${modelPath(diff.from)} → ${modelPath(diff.to)}`)
    const names = { dsh: 'DSH', codex: 'Codex', 'claude-code': 'Claude' }
    for (const column of diff.agents) {
      lines.push('', `### ${names[column.agent]} (${evidenceLabel(column.fromEvidence)} → ${evidenceLabel(column.toEvidence)})`, '')
      if (column.fromEvidence === 'unavailable' || column.toEvidence === 'unavailable') {
        lines.push('Directory change unknown.')
        continue
      }
      for (const change of column.changes) {
        const label = change.from === 'unknown' || change.to === 'unknown' ? `${change.from} → ${change.to}`
          : change.to === 'present' ? 'Added' : 'Removed'
        lines.push(`- ${label}: ${modelPath(change.displayPath)}`)
      }
      if (column.reordered) {
        const title = column.agent === 'dsh' ? 'Visible-session transition order' : 'Shared source order'
        const sequence = (rows: typeof column.reordered.from) => rows.map(row => modelPath(row.displayPath)).join(' → ')
        lines.push(`- ${title}: ${sequence(column.reordered.from)} / ${sequence(column.reordered.to)}`)
      } else if (!column.changes.length) lines.push('No established changes in presence or relative order.')
    }
  }

  return lines.join('\n')
}

/** Keep replay/policy-replaced presentation total across schema drift. */
export function formatSightlineToolValue(value: unknown): string {
  if (!looksLikeSightlineReport(value)) return INCOMPATIBLE_OUTPUT_MESSAGE
  try {
    return formatSightlineReportMarkdown(value)
  } catch {
    return INCOMPATIBLE_OUTPUT_MESSAGE
  }
}

function looksLikeSightlineReport(value: unknown): value is SightlineReport {
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.cwd !== 'string') return false
  if (!isRecord(value.surfaces) || !Array.isArray(value.divergences)) return false
  if (value.directoryComparison !== undefined && !validDirectoryComparison(value.directoryComparison)) return false

  for (const agent of AGENT_ORDER) {
    const surface = value.surfaces[agent]
    if (!isRecord(surface)) return false
    if (surface.agent !== agent) return false
    if (!isEvidence(surface.evidence)) return false
    if (!Array.isArray(surface.diagnostics) || !surface.diagnostics.every(item =>
      isRecord(item) && typeof item.code === 'string' && /^[a-z0-9-]+$/i.test(item.code)
      && typeof item.message === 'string',
    )) return false
  }

  return value.divergences.every((row) => {
    if (!isRecord(row) || typeof row.sourceKey !== 'string' || typeof row.displayPath !== 'string' || !Array.isArray(row.byAgent)) return false
    if (row.byAgent.length !== AGENT_ORDER.length) return false
    const valid = row.byAgent.every((entry) =>
      isRecord(entry)
      && (entry.agent === 'dsh' || entry.agent === 'codex' || entry.agent === 'claude-code')
      && (entry.presence === 'present' || entry.presence === 'absent' || entry.presence === 'unknown'),
    )
    return valid && new Set(row.byAgent.map(entry => entry.agent)).size === AGENT_ORDER.length
  })
}

function validDirectoryComparison(value: unknown): boolean {
  if (!isRecord(value) || typeof value.from !== 'string' || typeof value.to !== 'string'
    || !Array.isArray(value.agents) || value.agents.length !== AGENT_ORDER.length) return false
  const presence = (p: unknown) => p === 'present' || p === 'absent' || p === 'unknown'
  const paths = (v: unknown) => Array.isArray(v) && v.every(p => isRecord(p) && typeof p.sourceKey === 'string' && typeof p.displayPath === 'string')
  return value.agents.every((a, i) => isRecord(a) && a.agent === AGENT_ORDER[i]
    && isEvidence(a.fromEvidence) && isEvidence(a.toEvidence) && Array.isArray(a.changes)
    && a.changes.every(c => isRecord(c) && typeof c.displayPath === 'string' && typeof c.sourceKey === 'string'
      && presence(c.from) && presence(c.to))
    && (a.reordered === undefined || (isRecord(a.reordered) && paths(a.reordered.from) && paths(a.reordered.to))))
}

function isEvidence(value: unknown): value is SightlineReport['surfaces']['dsh']['evidence'] {
  return value === 'observed' || value === 'predicted' || value === 'unavailable'
}

function evidenceLabel(value: SightlineReport['surfaces']['dsh']['evidence']): string {
  switch (value) {
    case 'observed': return 'Observed'
    case 'predicted': return 'Predicted'
    case 'unavailable': return 'Unavailable'
  }
}

function presenceMark(value: 'present' | 'absent' | 'unknown' | undefined): string {
  switch (value) {
    case 'present': return '●'
    case 'absent': return ''
    case 'unknown':
    case undefined: return '?'
  }
}

function formatCell(entry?: AgentPresence): string {
  const mark = presenceMark(entry?.presence)
  const reason = entry?.reason
  if (reason?.kind === 'shadowed' && entry?.presence === 'absent' && typeof reason.selectedPath === 'string') {
    return `Selected instead: ${modelPath(reason.selectedPath)}`
  }
  if (reason?.kind === 'partial' && entry?.presence === 'present'
    && Number.isSafeInteger(reason.includedBytes) && Number.isSafeInteger(reason.totalBytes)
    && reason.includedBytes > 0 && reason.includedBytes < reason.totalBytes) {
    return `${mark} Partial: ${reason.includedBytes} / ${reason.totalBytes} bytes`
  }
  if (reason?.kind === 'deferred' && entry?.presence === 'unknown') return `${mark} Deferred until a matching file is read`
  return mark
}

function modelPath(value: string): string {
  if (path.win32.isAbsolute(value) || path.posix.isAbsolute(value)) return '(absolute source path omitted)'
  return value.replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
