import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { buildSightlineReport, ClaudeCodeAdapter, CodexAdapter, compareDirectoryReports, formatSightlineReportMarkdown, UnavailableDshAdapter } from '../src/index.js'
import type { SightlineReport } from '../src/index.js'

interface ClientRegistration {
  id: string
  factory: (require: (specifier: string) => unknown) => {
    apply: (ctx: unknown) => void
    inject: readonly string[]
  }
}

test('package exposes the supported DSH bundle and web client surfaces', async () => {
  const packageJson = JSON.parse(await readFile(path.resolve('package.json'), 'utf8')) as {
    version: string
    private?: boolean
    license?: string
    main: string
    repository?: { url?: string }
    publishConfig?: { access?: string }
    exports: Record<string, unknown>
    dsh: {
      bundle: { patch: string }
      client: { platform: string; inject: string[] }
    }
  }
  const patch = await readFile(path.resolve('cordis.patch.yml'), 'utf8')

  for (const filename of ['README.md', 'README.zh-CN.md']) {
    const readme = await readFile(path.resolve(filename), 'utf8')
    const tarball = `dsh-sightline-${packageJson.version}.tgz`
    const assets = `https://github.com/Charlie-Wang-03/dsh-sightline/releases/download/v${packageJson.version}`
    const install = readme.match(/dsh plugin --profile web add ([^\s`]+)/)
    assert.equal(install?.[1], `./${tarball}`, `${filename} should lead with the release tarball`)
    const beforeInstall = readme.slice(0, install?.index)
    for (const asset of [tarball, 'SHA256SUMS']) {
      assert.ok(beforeInstall.includes(`(${assets}/${asset})`), `${filename} should link to ${asset} before installation`)
    }
  }
  assert.notEqual(packageJson.private, true)
  assert.equal(packageJson.license, 'MIT')
  assert.match(packageJson.repository?.url ?? '', /Charlie-Wang-03\/dsh-sightline/)
  assert.equal(packageJson.publishConfig?.access, 'public')
  assert.equal(packageJson.main, 'dist/src/index.js')
  assert.equal(packageJson.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(packageJson.dsh.client.platform, 'web')
  assert.deepEqual(packageJson.dsh.client.inject, ['@deepseek-ai/dsh-client-ui-tool'])
  assert.equal(packageJson.exports['./client'], './client.js')
  assert.match(patch, /id: sightline/)
  assert.match(patch, /name: dsh-sightline/)
})

async function mountToolView() {
  const registration = await loadClientRegistration()
  assert.equal(registration.id, 'dsh-sightline')

  const fakeReact = {
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      return { type, props: { ...(props ?? {}), children } }
    },
  }

  const clientPlugin = registration.factory((specifier) => {
    if (specifier === 'react') return fakeReact
    throw new Error(`unexpected client require: ${specifier}`)
  })
  assert.deepEqual([...clientPlugin.inject], ['slots'])

  let injectedSlot: string | undefined
  let registeredSpec: Record<string, unknown> | undefined
  let component: ((props: { block: unknown }) => unknown) | undefined

  const ctx = {
    slots: {
      inject(name: string, callback: () => unknown) {
        injectedSlot = name
        return callback()
      },
      register(spec: Record<string, unknown>, candidate: (props: { block: unknown }) => unknown) {
        registeredSpec = spec
        component = candidate
        return () => undefined
      },
    },
  }

  clientPlugin.apply(ctx)
  assert.equal(injectedSlot, 'tool.call.toolview')
  assert.equal(registeredSpec?.name, 'tool.call.toolview')
  assert.equal(registeredSpec?.key, 'sightline')
  assert.ok(component)
  return component
}

test('client bundle registers a Sightline toolview and renders the canonical report meta', async () => {
  const component = await mountToolView()
  const report = sampleReport()
  const rendered = component({ block: { kind: 'tool-result', meta: report } })
  const text = collectText(rendered).join(' ')

  assert.match(text, /Sightline/)
  assert.match(text, /cwd: \/repo\/packages\/api/)
  assert.equal(elements(rendered, 'details').length, 0)
  const [header, firstFile] = elements(rendered, 'tr')
  assert.deepEqual(elements(header, 'th').map(node => collectText(node).join(' ')), [
    'Instruction source', 'DSH Observed in session', 'Codex Predicted from loading rules', 'Claude Predicted from loading rules',
  ])
  assert.deepEqual(elements(firstFile, 'td').map(node => collectText(node).join(' ')), ['Loaded', 'Loaded', 'Not loaded'])
  assert.match(text, /AGENTS\.md/)
  assert.match(text, /CLAUDE\.md/)
  assert.match(text, /\.claude\/rules\/always\.md/)
  assert.match(text, /Load status unknown/)
  assert.match(text, /claude-code: claude-path-scoped-rules-deferred — fixture/)

  const running = collectText(component({ block: { callId: 'call-1' } })).join(' ')
  assert.match(running, /Comparing workspace instruction surfaces/)

  const incompatible = collectText(component({ block: { kind: 'tool-result', meta: null } })).join(' ')
  assert.match(incompatible, /Structured Sightline report unavailable/)

  const malformedDiagnostic = structuredClone(report)
  malformedDiagnostic.surfaces['claude-code'].diagnostics = [null] as never
  const malformed = collectText(component({ block: { kind: 'tool-result', meta: malformedDiagnostic } })).join(' ')
  assert.match(malformed, /Structured Sightline report unavailable/)

  const extraSurface = { ...report, surfaces: { ...report.surfaces, extra: null } }
  const extra = collectText(component({ block: { kind: 'tool-result', meta: extraSurface } })).join(' ')
  assert.match(extra, /DSH Observed in session/)
  const duplicate = structuredClone(report)
  duplicate.divergences[0]!.byAgent[1]!.agent = 'dsh'
  assert.match(collectText(component({ block: { kind: 'tool-result', meta: duplicate } })).join(' '), /unavailable/)
})

test('replayed ToolView shows reversed shared sources and ignores offsets and unknown order', async () => {
  const component = await mountToolView()
  const report = sampleReport()
  const render = () => collectText(component({ block: { kind: 'tool-result', meta: report } })).join(' ')
  report.divergences[1]!.byAgent[1] = { agent: 'codex', presence: 'present', order: 4 }
  assert.doesNotMatch(render(), /Shared sources in different orders/)
  report.divergences[0]!.byAgent[1]!.order = 5
  const reversed = render()
  assert.match(reversed, /Shared sources in different orders/)
  assert.match(reversed, /DSH visible-session transition order.*AGENTS\.md → CLAUDE\.md/)
  assert.match(reversed, /Codex predicted order.*CLAUDE\.md → AGENTS\.md/)
  report.surfaces.dsh.evidence = 'unavailable'
  assert.doesNotMatch(render(), /Shared sources in different orders/)
  report.surfaces.dsh.evidence = 'observed'
  delete report.divergences[0]!.byAgent[1]!.order
  assert.doesNotMatch(render(), /Shared sources in different orders/)
})

test('directory comparison replays relative order and presence changes consistently', async () => {
  const original = sampleReport()
  const before = original as SightlineReport
  const after = structuredClone(original)
  after.cwd = '/repo/web'
  for (const surface of Object.values(after.surfaces)) surface.cwd = after.cwd
  after.divergences[0]!.byAgent[0]!.order = 4
  after.divergences[1]!.byAgent[0]!.order = 5
  assert.equal(compareDirectoryReports(before, after as SightlineReport).agents[0]?.reordered, undefined)
  after.divergences[0]!.byAgent[0]!.order = 6
  after.divergences[1]!.byAgent[1] = { agent: 'codex', presence: 'present', order: 3 }
  after.surfaces['claude-code'].evidence = 'unavailable'
  before.directoryComparison = compareDirectoryReports(before, after as SightlineReport)
  const component = await mountToolView()
  const panel = (meta: unknown) => collectText(component({ block: { kind: 'tool-result', meta } })).join(' ')
  for (const text of [panel(before), formatSightlineReportMarkdown(before)]) {
    assert.match(text, /Directory comparison: packages\/api → web/)
    assert.match(text, /Visible-session transition order: AGENTS\.md → CLAUDE\.md \/ CLAUDE\.md → AGENTS\.md/)
    assert.match(text, /Added: CLAUDE\.md/)
  }
  assert.match(formatSightlineReportMarkdown(before), /Claude \(Predicted → Unavailable\)/)
  assert.match(panel(before), /packages\/api · Predicted from loading rules → web · Evidence unavailable/)
  assert.match(panel({ ...before, directoryComparison: { agents: [null] } }), /report unavailable/)
  assert.throws(() => compareDirectoryReports(before, { ...before, repositoryRoot: '/other' }), /same repository/)
  assert.equal(compareDirectoryReports(before, before).agents.every(a => !a.changes.length && !a.reordered), true)
})

test('cross-directory panel puts changes first and folds only current-directory details, including empty comparisons', async () => {
  const component = await mountToolView()
  const report = sampleReport() as SightlineReport
  const after = { ...report, cwd: '/repo/web' }
  report.directoryComparison = compareDirectoryReports(report, after)
  const panel = component({ block: { kind: 'tool-result', meta: report } })
  const sections = elements(panel, 'section')
  assert.equal(sections[0]?.props['aria-label'], 'Directory comparison')
  assert.match(collectText(sections[0]).join(' '), /No established changes/)
  const [details] = elements(panel, 'details')
  assert.ok(details)
  assert.ok(!details.props.open)
  assert.match(collectText(elements(details, 'summary')[0]).join(' '), /Current directory matrix · packages\/api/)
  assert.equal(elements(details, 'table').length, 1)
  assert.equal(elements(panel, 'table').length, 1)
  assert.match(collectText(details).join(' '), /Diagnostics/)
  assert.ok(collectText(panel).indexOf('Directory comparison: packages/api → web') < collectText(panel).indexOf('Current directory matrix · packages/api'))
})

test('one report explains priority, byte coverage and conditional activation in both outputs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sightline-explanations-'))
  try {
    const repo = path.join(root, 'repo')
    const rule = '.claude/rules/api.md'
    await mkdir(path.dirname(path.join(repo, rule)), { recursive: true })
    await writeFile(path.join(repo, 'AGENTS.override.md'), '中123456')
    await writeFile(path.join(repo, 'AGENTS.md'), 'private shadowed body')
    await writeFile(path.join(repo, rule), '---\npaths: ["src/**"]\n---\nprivate rule body')
    const report = await buildSightlineReport([
      new UnavailableDshAdapter(), new CodexAdapter({ codexHome: root, maxProjectBytes: 4 }),
      new ClaudeCodeAdapter({ claudeHome: root }),
    ], { cwd: repo, repositoryRoot: repo })
    const entries = (filename: string) => report.divergences.find(row => row.displayPath === filename)?.byAgent
    assert.equal(entries('AGENTS.md')?.[1]?.presence, 'absent')
    assert.equal(entries('AGENTS.override.md')?.[1]?.presence, 'present')
    assert.equal(entries(rule)?.[2]?.presence, 'unknown')
    assert.equal(entries(rule)?.[0]?.presence, 'unknown')
    const component = await mountToolView()
    const panel = collectText(component({ block: { kind: 'tool-result', meta: report } })).join(' ')
    const markdown = formatSightlineReportMarkdown(report)
    for (const output of [panel, markdown]) {
      assert.match(output, /AGENTS\.md[^\n]*Selected instead: AGENTS\.override\.md/)
      assert.match(output, /\.claude\/rules\/api\.md[^\n]*Deferred until a matching file is read/)
      assert.doesNotMatch(output, /private (rule|shadowed) body/)
    }
    assert.match(markdown, /Partial: 4 \/ 9 bytes/)
    assert.match(panel, /AGENTS\.override\.md[^\n]*Partially loaded · 4 \/ 9 bytes/)
    assert.match(panel, /DSH Evidence unavailable/)
    assert.ok(!markdown.includes(repo))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

async function loadClientRegistration(): Promise<ClientRegistration> {
  const code = await readFile(path.resolve('client.js'), 'utf8')
  let registration: ClientRegistration | undefined
  const sandbox = {
    __ModuleLoader__: {
      load(value: ClientRegistration) {
        registration = value
      },
    },
  }

  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  assert.ok(registration, 'client.js did not register with __ModuleLoader__')
  return registration
}

interface TestElement { type: string; props: Record<string, unknown> }

function elements(value: unknown, type: string): TestElement[] {
  if (Array.isArray(value)) return value.flatMap(child => elements(child, type))
  if (!value || typeof value !== 'object') return []
  const node = value as TestElement
  const children = elements(node.props.children, type)
  return node.type === type ? [node, ...children] : children
}

function collectText(value: unknown, output: string[] = []): string[] {
  if (typeof value === 'string' || typeof value === 'number') {
    output.push(String(value))
    return output
  }
  if (Array.isArray(value)) {
    for (const item of value) collectText(item, output)
    return output
  }
  if (value !== null && typeof value === 'object') {
    const { type, props } = value as { type?: unknown; props?: { children?: unknown } }
    if (props?.children !== undefined) collectText(props.children, output)
    if (type === 'tr') output.push('\n')
  }
  return output
}

function sampleReport() {
  return {
    schemaVersion: 1,
    repositoryRoot: '/repo',
    cwd: '/repo/packages/api',
    surfaces: {
      dsh: {
        agent: 'dsh',
        evidence: 'observed',
        cwd: '/repo/packages/api',
        resolverVersion: 'dsh-test',
        sources: [],
        diagnostics: [],
      },
      codex: {
        agent: 'codex',
        evidence: 'predicted',
        cwd: '/repo/packages/api',
        resolverVersion: 'codex-test',
        sources: [],
        diagnostics: [],
      },
      'claude-code': {
        agent: 'claude-code',
        evidence: 'predicted',
        cwd: '/repo/packages/api',
        resolverVersion: 'claude-test',
        sources: [],
        diagnostics: [{ code: 'claude-path-scoped-rules-deferred', message: 'fixture' }],
      },
    },
    divergences: [
      {
        sourceKey: 'repo:AGENTS.md',
        displayPath: 'AGENTS.md',
        byAgent: [
          { agent: 'dsh', presence: 'present', order: 0 },
          { agent: 'codex', presence: 'present', order: 0 },
          { agent: 'claude-code', presence: 'absent' },
        ],
      },
      {
        sourceKey: 'repo:CLAUDE.md',
        displayPath: 'CLAUDE.md',
        byAgent: [
          { agent: 'dsh', presence: 'present', order: 1 },
          { agent: 'codex', presence: 'absent' },
          { agent: 'claude-code', presence: 'present', order: 0 },
        ],
      },
      {
        sourceKey: 'repo:.claude/rules/always.md',
        displayPath: '.claude/rules/always.md',
        byAgent: [
          { agent: 'dsh', presence: 'unknown' },
          { agent: 'codex', presence: 'absent' },
          { agent: 'claude-code', presence: 'present', order: 1 },
        ],
      },
    ],
  }
}
