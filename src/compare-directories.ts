import path from 'node:path'
import { AGENT_ORDER } from './compare.js'
import { compareText } from './compare-text.js'
import { isWithinRepository, repositoryDisplayPath } from './filesystem.js'
import type { AgentDirectoryComparison, DirectoryComparison, DivergenceRow, SightlineReport } from './contracts.js'

/** Compare two already-resolved views without acquiring or borrowing session evidence. */
export function compareDirectoryReports(before: SightlineReport, after: SightlineReport): DirectoryComparison {
  const root = before.repositoryRoot
  if (path.resolve(root) !== path.resolve(after.repositoryRoot)
    || !isWithinRepository(root, before.cwd) || !isWithinRepository(root, after.cwd)) {
    throw Error('Directory comparison requires both views to belong to the same repository.')
  }
  const index = (rows: readonly DivergenceRow[]) => new Map(rows.map(row => [row.sourceKey, row]))
  const left = index(before.divergences)
  const right = index(after.divergences)
  const catalog = [...new Map([...left, ...right]).values()]
    .sort((a, b) => compareText(a.displayPath, b.displayPath) || compareText(a.sourceKey, b.sourceKey))
  const agents = AGENT_ORDER.map((agent): AgentDirectoryComparison => {
    const start = before.surfaces[agent]
    const end = after.surfaces[agent]
    const result: AgentDirectoryComparison = { agent, fromEvidence: start.evidence, toEvidence: end.evidence, changes: [] }
    if (start.evidence === 'unavailable' || end.evidence === 'unavailable') return result
    const startUnknown = new Set(start.uncertainSourceKeys)
    const endUnknown = new Set(end.uncertainSourceKeys)
    const shared: { sourceKey: string; displayPath: string; from: number | undefined; to: number | undefined }[] = []
    for (const { sourceKey, displayPath } of catalog) {
      const a = left.get(sourceKey)?.byAgent.find(entry => entry.agent === agent)
      const b = right.get(sourceKey)?.byAgent.find(entry => entry.agent === agent)
      const from = a?.presence ?? (startUnknown.has(sourceKey) ? 'unknown' : 'absent')
      const to = b?.presence ?? (endUnknown.has(sourceKey) ? 'unknown' : 'absent')
      if (from !== to) result.changes.push({ sourceKey, displayPath, from, to })
      if (a?.presence === 'present' && b?.presence === 'present') {
        shared.push({ sourceKey, displayPath, from: a.order, to: b.order })
      }
    }
    const ordered = (side: 'from' | 'to') => {
      const positions = shared.map(row => row[side])
      if (positions.some(order => order === undefined || !Number.isSafeInteger(order) || order < 0)
        || new Set(positions).size !== positions.length) return undefined
      return [...shared].sort((a, b) => a[side]! - b[side]!)
    }
    const first = ordered('from')
    const second = ordered('to')
    if (first && second && first.some((row, i) => row !== second[i])) {
      const source = ({ sourceKey, displayPath }: (typeof shared)[number]) => ({ sourceKey, displayPath })
      result.reordered = { from: first.map(source), to: second.map(source) }
    }
    return result
  })
  return {
    from: repositoryDisplayPath(root, before.cwd) || '.',
    to: repositoryDisplayPath(root, after.cwd) || '.',
    agents,
  }
}
