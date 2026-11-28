import type {
  AgentId,
  AgentPresence,
  DivergenceRow,
  EffectiveInstructionSurface,
  SourceReason,
} from './contracts.js'
import { compareText } from './compare-text.js'

export const AGENT_ORDER = ['dsh', 'codex', 'claude-code'] as const satisfies readonly AgentId[]

export function compareInstructionSurfaces(
  surfaces: Readonly<Record<AgentId, EffectiveInstructionSurface>>,
): DivergenceRow[] {
  const sourceCatalog = new Map<string, { displayPath: string; orders: Map<AgentId, number>; reasons: Map<AgentId, SourceReason> }>()
  function rowFor(source: { sourceKey: string; displayPath: string }) {
    let row = sourceCatalog.get(source.sourceKey)
    if (!row) {
      row = { displayPath: source.displayPath, orders: new Map(), reasons: new Map() }
      sourceCatalog.set(source.sourceKey, row)
    }
    return row
  }
  const uncertain = new Map<AgentId, Set<string>>()

  for (const agent of AGENT_ORDER) {
    uncertain.set(agent, new Set(surfaces[agent].uncertainSourceKeys))
    for (const source of surfaces[agent].sources) {
      const row = rowFor(source)
      if (!row.orders.has(agent)) row.orders.set(agent, source.order)
    }
    if (surfaces[agent].evidence === 'unavailable') continue
    for (const decision of surfaces[agent].decisions ?? []) {
      rowFor(decision).reasons.set(agent, decision.reason)
    }
  }

  return [...sourceCatalog.entries()]
    .sort(([keyA, a], [keyB, b]) => compareText(a.displayPath, b.displayPath) || compareText(keyA, keyB))
    .map(([sourceKey, { displayPath, orders, reasons }]) => ({
      sourceKey,
      displayPath,
      byAgent: AGENT_ORDER.map((agent) => {
        const reason = reasons.get(agent)
        const uncertainSource = reason?.kind === 'deferred' || uncertain.get(agent)?.has(sourceKey) === true
        const entry = presenceForAgent(surfaces[agent], orders.get(agent), uncertainSource)
        return reason ? { ...entry, reason } : entry
      }),
    }))
}

function presenceForAgent(
  surface: EffectiveInstructionSurface,
  order: number | undefined,
  uncertain: boolean,
): AgentPresence {
  if (surface.evidence === 'unavailable') {
    return { agent: surface.agent, presence: 'unknown' }
  }

  if (order === undefined) return { agent: surface.agent, presence: uncertain ? 'unknown' : 'absent' }

  return {
    agent: surface.agent,
    presence: 'present',
    order,
  }
}
