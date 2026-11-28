;(function registerSightlineClient(global) {
  const loader = global.__ModuleLoader__
  if (loader === undefined || typeof loader.load !== 'function') {
    throw new Error('dsh-sightline/client requires the DSH client module loader')
  }

  loader.load({
    id: 'dsh-sightline',
    factory(require) {
      const React = require('react')
      const h = React.createElement

      const inject = ['slots']
      const agents = ['dsh', 'codex', 'claude-code']
      const names = { dsh: 'DSH', codex: 'Codex', 'claude-code': 'Claude' }
      const orderLabels = {
        dsh: 'DSH visible-session transition order',
        codex: 'Codex predicted order',
        'claude-code': 'Claude predicted order',
      }

      function apply(ctx) {
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register(
            { name: 'tool.call.toolview', key: 'sightline' },
            SightlineToolView,
          ),
        )
      }

      function SightlineToolView({ block }) {
        if (!isSettledToolResult(block)) {
          return h(
            'div',
            { style: cardStyle },
            h('div', { style: titleStyle }, 'Sightline'),
            h('div', { style: mutedStyle }, 'Comparing workspace instruction surfaces…'),
          )
        }

        const report = parseReport(block.meta)
        if (report === undefined) {
          return h(
            'div',
            { style: cardStyle },
            h('div', { style: titleStyle }, 'Sightline'),
            h('div', { style: mutedStyle }, 'Structured Sightline report unavailable.'),
          )
        }

        const diff = report.directoryComparison
        const matrix = renderCurrentDirectory(report)
        return h('div', { style: cardStyle, 'data-sightline-panel': 'v0.1' },
          h('div', { style: titleStyle }, 'Sightline'),
          diff && renderDirectoryComparison(diff),
          diff ? h('details', { style: disclosureStyle },
            h('summary', { style: summaryStyle }, `Current directory matrix · ${diff.from}`), matrix) : matrix)
      }

      function renderCurrentDirectory(report) {
        const rows = report.divergences.length === 0
          ? [h(
              'tr',
              { key: 'empty' },
              h('td', { colSpan: 4, style: sourceCellStyle }, 'No instruction sources established'),
            )]
          : report.divergences.map((row) => {
              const byAgent = new Map(row.byAgent.map(entry => [entry.agent, entry]))
              return h(
                'tr',
                { key: row.sourceKey },
                h('th', { scope: 'row', style: sourceCellStyle }, row.displayPath),
                ...agents.map(agent => {
                  const entry = byAgent.get(agent)
                  return h('td', { key: agent, style: statusCellStyle }, fileStatus(entry))
                }),
              )
            })

        const diagnostics = agents
          .flatMap((agent) => report.surfaces[agent].diagnostics.map(
            (item) => `${agent}: ${item.code} — ${item.message}`,
          ))

        return h(
          'div',
          null,
          h('div', { style: cwdStyle }, `cwd: ${report.cwd}`),
          h(
            'div',
            { style: tableWrapStyle },
            h(
              'table',
              { style: tableStyle, 'aria-label': 'Sightline instruction surface comparison' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', { scope: 'col', style: headerCellStyle }, 'Instruction source'),
                  ...agents.map(agent => h('th', { key: agent, scope: 'col', style: headerCellStyle },
                    names[agent], h('div', { style: evidenceStyle }, evidenceLabel(report.surfaces[agent].evidence)))),
                ),
              ),
              h('tbody', null, ...rows),
            ),
          ),
          renderOrderDifferences(report),
          diagnostics.length === 0
            ? null
            : h('div', { style: diagnosticStyle }, `Diagnostics: ${diagnostics.join(' · ')}`),
        )
      }

      return { apply, inject }

      function renderDirectoryComparison(diff) {
        return h('section', { 'aria-label': 'Directory comparison' },
          h('strong', null, `Directory comparison: ${diff.from} → ${diff.to}`),
          ...diff.agents.map(column => {
            const evidence = column.fromEvidence === column.toEvidence
              ? `Both directories · ${evidenceLabel(column.fromEvidence)}`
              : `${diff.from} · ${evidenceLabel(column.fromEvidence)} → ${diff.to} · ${evidenceLabel(column.toEvidence)}`
            const lines = []
            if (column.fromEvidence === 'unavailable' || column.toEvidence === 'unavailable') {
              lines.push('Directory change unknown.')
            } else {
              for (const change of column.changes) {
                const label = change.from === 'unknown' || change.to === 'unknown' ? `${presenceLabel(change.from)} → ${presenceLabel(change.to)}`
                  : change.to === 'present' ? 'Added' : 'Removed'
                lines.push(`${label}: ${change.displayPath}`)
              }
              if (column.reordered) {
                const title = column.agent === 'dsh' ? 'Visible-session transition order' : 'Shared source order'
                const sequence = rows => rows.map(row => row.displayPath).join(' → ')
                lines.push(`${title}: ${sequence(column.reordered.from)} / ${sequence(column.reordered.to)}`)
              }
              if (!lines.length) lines.push('No established changes in presence or relative order.')
            }
            return h('div', { key: column.agent, style: orderPairStyle }, h('strong', null, names[column.agent]),
              h('div', { style: evidenceStyle }, evidence),
              ...lines.map((line, i) => h('div', { key: i }, line)))
          }))
      }

      function renderOrderDifferences(report) {
        const sequences = new Map()
        for (const agent of agents) {
          if (report.surfaces[agent].evidence === 'unavailable') continue
          const positions = new Map()
          for (const row of report.divergences) {
            const entry = row.byAgent.find(item => item.agent === agent)
            if (entry.presence === 'present' && Number.isSafeInteger(entry.order) && entry.order >= 0) {
              positions.set(row, entry.order)
            }
          }
          sequences.set(agent, positions)
        }

        const differences = []
        for (const [index, left] of agents.entries()) {
          for (const right of agents.slice(index + 1)) {
            const a = sequences.get(left)
            const b = sequences.get(right)
            if (!a || !b) continue
            const shared = [...a.keys()].filter(row => b.has(row))
            if (shared.length < 2) continue
            const aRows = orderedRows(shared, a)
            const bRows = orderedRows(shared, b)
            if (!aRows || !bRows || aRows.every((row, i) => row === bRows[i])) continue
            const names = new Set(shared.map(row => row.displayPath))
            const label = row => names.size === shared.length ? row.displayPath : row.sourceKey
            differences.push(h('div', { key: left + '/' + right, style: orderPairStyle },
              h('div', null, h('strong', null, orderLabels[left]), ' · ', aRows.map(label).join(' → ')),
              h('div', null, h('strong', null, orderLabels[right]), ' · ', bRows.map(label).join(' → ')),
            ))
          }
        }
        if (differences.length === 0) return null
        return h('section', { 'aria-label': 'Shared sources in different orders' },
          h('strong', { style: headerCellStyle }, 'Shared sources in different orders'), ...differences)
      }

      function orderedRows(rows, positions) {
        const sorted = [...rows].sort((a, b) => positions.get(a) - positions.get(b))
        if (sorted.some((row, i) => i > 0 && positions.get(row) === positions.get(sorted[i - 1]))) return undefined
        return sorted
      }

      function isSettledToolResult(value) {
        return value !== null && typeof value === 'object' && value.kind === 'tool-result'
      }

      function parseReport(value) {
        if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.cwd !== 'string') return undefined
        if (!isRecord(value.surfaces) || !Array.isArray(value.divergences)) return undefined
        if (value.directoryComparison !== undefined) {
          const diff = value.directoryComparison
          const paths = v => Array.isArray(v) && v.every(p => isRecord(p) && typeof p.sourceKey === 'string' && typeof p.displayPath === 'string')
          if (!isRecord(diff) || typeof diff.from !== 'string' || typeof diff.to !== 'string'
            || !Array.isArray(diff.agents) || diff.agents.length !== agents.length
            || !diff.agents.every((a, i) => isRecord(a) && a.agent === agents[i] && isEvidence(a.fromEvidence)
              && isEvidence(a.toEvidence) && Array.isArray(a.changes) && a.changes.every(c =>
                isRecord(c) && typeof c.displayPath === 'string' && typeof c.sourceKey === 'string' && isPresence(c.from) && isPresence(c.to))
              && (a.reordered === undefined || (isRecord(a.reordered) && paths(a.reordered.from) && paths(a.reordered.to))))) return undefined
        }
        for (const agent of agents) {
          const surface = value.surfaces[agent]
          if (!isRecord(surface) || surface.agent !== agent || !isEvidence(surface.evidence)) return undefined
          if (!Array.isArray(surface.diagnostics)) return undefined
          if (!surface.diagnostics.every((item) =>
            isRecord(item) && typeof item.code === 'string' && typeof item.message === 'string'
          )) return undefined
        }
        for (const row of value.divergences) {
          if (!isRecord(row) || typeof row.sourceKey !== 'string' || typeof row.displayPath !== 'string') return undefined
          if (!Array.isArray(row.byAgent) || row.byAgent.length !== agents.length) return undefined
          if (!row.byAgent.every((entry) => isRecord(entry) && isAgent(entry.agent) && isPresence(entry.presence))) return undefined
          if (new Set(row.byAgent.map(entry => entry.agent)).size !== agents.length) return undefined
        }
        return value
      }

      function isRecord(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value)
      }

      function isAgent(value) {
        return value === 'dsh' || value === 'codex' || value === 'claude-code'
      }

      function isEvidence(value) {
        return value === 'observed' || value === 'predicted' || value === 'unavailable'
      }

      function isPresence(value) {
        return value === 'present' || value === 'absent' || value === 'unknown'
      }

      function evidenceLabel(value) {
        if (value === 'observed') return 'Observed in session'
        if (value === 'predicted') return 'Predicted from loading rules'
        return 'Evidence unavailable'
      }

      function presenceLabel(value) {
        if (value === 'present') return 'Loaded'
        if (value === 'absent') return 'Not loaded'
        return 'Load status unknown'
      }

      function fileStatus({ presence, reason }) {
        if (reason?.kind === 'shadowed' && presence === 'absent' && typeof reason.selectedPath === 'string') {
          return h('div', null, presenceLabel(presence), h('div', null, `Selected instead: ${reason.selectedPath}`))
        }
        if (reason?.kind === 'partial' && presence === 'present'
          && Number.isSafeInteger(reason.includedBytes) && Number.isSafeInteger(reason.totalBytes)
          && reason.includedBytes > 0 && reason.includedBytes < reason.totalBytes) {
          return `Partially loaded · ${reason.includedBytes} / ${reason.totalBytes} bytes`
        }
        if (reason?.kind === 'deferred' && presence === 'unknown') return 'Deferred until a matching file is read'
        return presenceLabel(presence)
      }
    },
  })

  const cardStyle = {
    border: '1px solid rgba(127,127,127,.28)',
    borderRadius: '12px',
    padding: '12px',
    margin: '6px 0',
    background: 'rgba(127,127,127,.055)',
    color: 'inherit',
  }
  const titleStyle = { fontSize: '14px', fontWeight: 650, lineHeight: 1.3 }
  const mutedStyle = { fontSize: '12px', opacity: .68, marginTop: '2px' }
  const cwdStyle = { fontSize: '11px', opacity: .72, marginTop: '5px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', overflowWrap: 'anywhere' }
  const evidenceStyle = { fontSize: '12px', fontWeight: 400, opacity: .8 }
  const disclosureStyle = { marginTop: '12px', borderTop: '1px solid rgba(127,127,127,.24)', paddingTop: '8px' }
  const summaryStyle = { cursor: 'pointer', fontWeight: 600, overflowWrap: 'anywhere', display: 'list-item' }
  const tableWrapStyle = { overflowX: 'auto', marginTop: '10px' }
  const tableStyle = { width: '100%', borderCollapse: 'collapse', fontSize: '12px' }
  const headerCellStyle = { textAlign: 'left', verticalAlign: 'top', fontWeight: 600, padding: '5px 7px', borderBottom: '1px solid rgba(127,127,127,.24)' }
  const sourceCellStyle = { textAlign: 'left', fontWeight: 400, padding: '6px 7px', borderBottom: '1px solid rgba(127,127,127,.14)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', overflowWrap: 'anywhere' }
  const statusCellStyle = { textAlign: 'left', verticalAlign: 'top', padding: '6px 7px', borderBottom: '1px solid rgba(127,127,127,.14)', minWidth: '68px', overflowWrap: 'anywhere' }
  const diagnosticStyle = { fontSize: '11px', opacity: .7, marginTop: '8px' }
  const orderPairStyle = { fontSize: '12px', lineHeight: 1.5, margin: '6px 0', overflowWrap: 'anywhere' }
})(globalThis)
