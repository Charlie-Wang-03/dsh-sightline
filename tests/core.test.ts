import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildSightlineReport,
  ClaudeCodeAdapter,
  CodexAdapter,
  compareInstructionSurfaces,
  normalizePathForKey,
  nodeReadOnlyFileAccess,
  UnavailableDshAdapter,
} from '../src/index.js'
import type { AgentId, EffectiveInstructionSurface, InstructionSource } from '../src/contracts.js'

test('Codex predicts global, override, nested, and configured fallback sources in order', async () => {
  const fixture = await createFixture('codex')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const cwd = path.join(repositoryRoot, 'packages', 'api')
    const codexHome = path.join(fixture.root, 'codex-home')

    await put(repositoryRoot, 'AGENTS.md', 'root normal')
    await put(repositoryRoot, 'AGENTS.override.md', 'root override')
    await put(repositoryRoot, 'packages/AGENTS.md', 'packages rules')
    await put(repositoryRoot, 'packages/api/GUIDANCE.md', 'api fallback')
    await put(codexHome, 'AGENTS.md', 'global rules')

    const surface = await new CodexAdapter({
      codexHome,
      fallbackFilenames: ['GUIDANCE.md'],
    }).resolve({ repositoryRoot, cwd })

    assert.equal(surface.evidence, 'predicted')
    assert.deepEqual(
      surface.sources.map((source) => source.sourceKey),
      [
        'global:codex:AGENTS.md',
        'repo:AGENTS.override.md',
        'repo:packages/AGENTS.md',
        'repo:packages/api/GUIDANCE.md',
      ],
    )
    assert.equal(surface.sources.some((source) => source.sourceKey === 'repo:AGENTS.md'), false)
    assert.deepEqual(
      surface.sources.map((source) => source.order),
      [0, 1, 2, 3],
    )
  } finally {
    await fixture.cleanup()
  }
})

test('Codex spends project bytes only on selected files with nonblank included content', async () => {
  const fixture = await createFixture('codex-budget')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const codexHome = path.join(fixture.root, 'home')
    const cwd = path.join(repositoryRoot, 'pkg', 'api')
    await put(codexHome, 'AGENTS.override.md', ' \n')
    await put(codexHome, 'AGENTS.md', 'global')
    await put(repositoryRoot, 'AGENTS.override.md', '    beyond budget')
    await put(repositoryRoot, 'AGENTS.md', 'shadowed')
    await put(repositoryRoot, 'pkg/AGENTS.md', '中')
    await put(cwd, 'AGENTS.md', 'api')

    const surface = await new CodexAdapter({ codexHome, maxProjectBytes: 4 }).resolve({ repositoryRoot, cwd })
    assert.deepEqual(surface.sources.map(s => s.sourceKey), [
      'global:codex:AGENTS.md', 'repo:pkg/AGENTS.md', 'repo:pkg/api/AGENTS.md',
    ])
    assert.deepEqual(surface.sources.slice(1).map(s => s.provenance?.bytesIncluded), [3, 1])
    assert.equal(surface.sources.at(-1)?.provenance?.truncated, true)
  } finally {
    await fixture.cleanup()
  }
})

test('Codex explains existing lower-priority files using metadata alone', async () => {
  const fixture = await createFixture('codex-shadowed')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const codexHome = path.join(fixture.root, 'codex')
    await put(codexHome, 'AGENTS.override.md', 'global winner')
    await put(codexHome, 'AGENTS.md', 'global loser')
    await put(repositoryRoot, 'AGENTS.override.md', ' \n')
    await put(repositoryRoot, 'AGENTS.md', 'project loser')
    await put(repositoryRoot, 'TEAM.md', 'fallback loser')
    const reads: string[] = []
    const adapter = new CodexAdapter({
      codexHome, fallbackFilenames: ['TEAM.md', 'MISSING.md'],
      fileAccess: {
        ...nodeReadOnlyFileAccess,
        async readText(...args) {
          reads.push(args[0])
          return nodeReadOnlyFileAccess.readText(...args)
        },
      },
    })
    const result = await adapter.resolve({ repositoryRoot, cwd: repositoryRoot })
    assert.deepEqual(result.sources.map(s => s.sourceKey), ['global:codex:AGENTS.override.md'])
    assert.deepEqual(result.decisions?.map(d => [d.displayPath, d.reason]), [
      ['~/.codex/AGENTS.md', { kind: 'shadowed', selectedPath: '~/.codex/AGENTS.override.md' }],
      ['AGENTS.md', { kind: 'shadowed', selectedPath: 'AGENTS.override.md' }],
      ['TEAM.md', { kind: 'shadowed', selectedPath: 'AGENTS.override.md' }],
    ])
    assert.deepEqual(reads, [path.join(codexHome, 'AGENTS.override.md'), path.join(repositoryRoot, 'AGENTS.override.md')])
  } finally {
    await fixture.cleanup()
  }
})

test('Codex reports partial coverage only when the included prefix contributes bytes', async () => {
  const fixture = await createFixture('codex-partial')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const cwd = path.join(repositoryRoot, 'pkg')
    await put(repositoryRoot, 'AGENTS.md', '  beyond')
    await put(cwd, 'AGENTS.md', '中')
    const resolve = (maxProjectBytes: number) =>
      new CodexAdapter({ codexHome: fixture.root, maxProjectBytes }).resolve({ repositoryRoot, cwd })
    const partial = await resolve(2)
    assert.deepEqual(partial.decisions, [{
      sourceKey: 'repo:pkg/AGENTS.md', displayPath: 'pkg/AGENTS.md',
      reason: { kind: 'partial', includedBytes: 2, totalBytes: 3 },
    }])
    assert.deepEqual((await resolve(0)).sources, [])
    const exact = await resolve(11)
    assert.equal(exact.sources.length, 2)
    assert.equal(exact.decisions, undefined)
  } finally {
    await fixture.cleanup()
  }
})

test('Codex reports an unavailable surface when cwd escapes the repository root', async () => {
  const fixture = await createFixture('codex-outside')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const outside = path.join(fixture.root, 'outside')
    await mkdir(repositoryRoot, { recursive: true })
    await mkdir(outside, { recursive: true })

    const surface = await new CodexAdapter({ codexHome: path.join(fixture.root, 'home') }).resolve({
      repositoryRoot,
      cwd: outside,
    })

    assert.equal(surface.evidence, 'unavailable')
    assert.equal(surface.sources.length, 0)
    assert.equal(surface.diagnostics[0]?.code, 'codex-resolution-failed')
  } finally {
    await fixture.cleanup()
  }
})

test('Codex ignores fallback entries that address another directory', async () => {
  const fixture = await createFixture('codex-filenames')
  try {
    const cwd = path.join(fixture.root, 'repo')
    await put(cwd, 'nested/NOTES.md', 'nested')
    await put(cwd, 'NOTES.md', 'valid')
    const surface = await new CodexAdapter({
      codexHome: path.join(fixture.root, 'home'),
      fallbackFilenames: ['nested/NOTES.md', 'NOTES.md'],
    }).resolve({ repositoryRoot: cwd, cwd })
    assert.deepEqual(surface.sources.map(source => source.sourceKey), ['repo:NOTES.md'])
    assert.equal(surface.diagnostics[0]?.code, 'codex-invalid-fallback-filename')
  } finally {
    await fixture.cleanup()
  }
})

test('Claude predicts user/project memory and always-loaded rules while deferring path rules', async () => {
  const fixture = await createFixture('claude')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const cwd = path.join(repositoryRoot, 'packages', 'api')
    const claudeHome = path.join(fixture.root, 'claude-home')

    await put(claudeHome, 'CLAUDE.md', 'global memory')
    await put(repositoryRoot, 'CLAUDE.md', 'root memory')
    await put(repositoryRoot, 'packages/CLAUDE.md', 'package memory')
    await put(repositoryRoot, '.claude/rules/always.md', 'Always use pnpm.')
    await put(
      repositoryRoot,
      '.claude/rules/api.md',
      '\uFEFF---\r\npaths:\r\n  - "packages/api/**"\r\n---  \r\nValidate API inputs.',
    )

    const surface = await new ClaudeCodeAdapter({ claudeHome }).resolve({ repositoryRoot, cwd })

    assert.equal(surface.evidence, 'predicted')
    assert.deepEqual(
      surface.sources.map((source) => source.sourceKey),
      [
        'global:claude-code:CLAUDE.md',
        'repo:CLAUDE.md',
        'repo:.claude/rules/always.md',
        'repo:packages/CLAUDE.md',
      ],
    )
    assert.equal(
      surface.sources.some((source) => source.sourceKey === 'repo:.claude/rules/api.md'),
      false,
    )
    assert.equal(surface.diagnostics[0]?.code, 'claude-path-scoped-rules-deferred')
    const ruleKey = 'repo:.claude/rules/api.md'
    const rows = compareInstructionSurfaces({
      dsh: makeSurface('dsh', 'observed', [source(ruleKey, '.claude/rules/api.md', 0)]),
      codex: makeSurface('codex', 'predicted', []),
      'claude-code': surface,
    })
    assert.equal(rows.find(row => row.sourceKey === ruleKey)?.byAgent[2]?.presence, 'unknown')
  } finally {
    await fixture.cleanup()
  }
})

test('Claude layers both project locations and local overlays along the cwd chain', async () => {
  const fixture = await createFixture('claude-layers')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const adapter = new ClaudeCodeAdapter({ claudeHome: path.join(fixture.root, 'home') })
    const paths = [
      'CLAUDE.md', '.claude/CLAUDE.md', '.claude/rules/team.md', 'CLAUDE.local.md',
      'pkg/.claude/CLAUDE.md', 'pkg/CLAUDE.local.md',
    ]
    for (const filename of [...paths, 'sibling/CLAUDE.local.md']) await put(repositoryRoot, filename, filename)
    const surface = await adapter.resolve({ repositoryRoot, cwd: path.join(repositoryRoot, 'pkg') })
    assert.equal(surface.evidence, 'predicted')
    assert.deepEqual(surface.sources.map(s => [s.sourceKey, s.scope, s.order]), paths.map((filename, index) => [
      'repo:' + filename, ['repository', 'repository', 'rule', 'local-overlay', 'nested', 'local-overlay'][index], index,
    ]))
    const insideConfig = await adapter.resolve({ repositoryRoot, cwd: path.join(repositoryRoot, '.claude') })
    assert.deepEqual(insideConfig.sources.map(s => s.displayPath), paths.slice(0, 4))
    await put(repositoryRoot, 'other/.claude', 'regular file')
    await put(repositoryRoot, 'other/CLAUDE.local.md', 'overlay')
    const other = await adapter.resolve({ repositoryRoot, cwd: path.join(repositoryRoot, 'other') })
    assert.equal(other.sources.at(-1)?.displayPath, 'other/CLAUDE.local.md')
  } finally {
    await fixture.cleanup()
  }
})

test('Claude loads ancestor rules before each local overlay and defers nested path rules', async () => {
  const fixture = await createFixture('claude-nested-rules')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const cwd = path.join(repositoryRoot, 'pkg', 'src')
    const expected = [
      '.claude/rules/root.md', 'pkg/.claude/CLAUDE.md', 'pkg/.claude/rules/shared/team.md',
      'pkg/CLAUDE.local.md', 'pkg/src/.claude/rules/cwd.md', 'pkg/src/CLAUDE.local.md',
    ]
    for (const filename of [...expected, 'sibling/.claude/rules/other.md']) {
      await put(repositoryRoot, filename, filename)
    }
    const scoped = 'pkg/.claude/rules/conditional.md'
    await put(repositoryRoot, scoped, '---\npaths: ["src/**"]\n---\nConditional rule')
    const surface = await new ClaudeCodeAdapter({ claudeHome: path.join(fixture.root, 'home') })
      .resolve({ repositoryRoot, cwd })
    assert.deepEqual(surface.sources.map(s => s.displayPath), expected)
    assert.deepEqual(surface.uncertainSourceKeys, ['repo:' + scoped])
    assert.equal(surface.diagnostics[0]?.code, 'claude-path-scoped-rules-deferred')
  } finally {
    await fixture.cleanup()
  }
})

test('Claude skips empty and whitespace-only memory and rules at startup', async () => {
  const fixture = await createFixture('claude-blank')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const claudeHome = path.join(fixture.root, 'home')
    await put(claudeHome, 'CLAUDE.md', '\t\n')
    await put(repositoryRoot, 'CLAUDE.md', '')
    await put(repositoryRoot, '.claude/CLAUDE.md', '  ')
    await put(repositoryRoot, '.claude/rules/blank.md', '\r\n')
    await put(repositoryRoot, 'pkg/CLAUDE.md', '  Real memory\n')
    await put(repositoryRoot, 'pkg/CLAUDE.local.md', ' \n')
    const surface = await new ClaudeCodeAdapter({ claudeHome })
      .resolve({ repositoryRoot, cwd: path.join(repositoryRoot, 'pkg') })
    assert.equal(surface.evidence, 'predicted')
    assert.deepEqual(surface.sources.map(s => [s.displayPath, s.order]), [['pkg/CLAUDE.md', 0]])
  } finally {
    await fixture.cleanup()
  }
})

test('comparison preserves unavailable as unknown instead of absence', () => {
  const surfaces = {
    dsh: makeSurface('dsh', 'unavailable', []),
    codex: makeSurface('codex', 'predicted', [source('repo:AGENTS.md', 'AGENTS.md', 0)]),
    'claude-code': makeSurface('claude-code', 'predicted', [
      source('repo:CLAUDE.md', 'CLAUDE.md', 0),
    ]),
  } satisfies Record<AgentId, EffectiveInstructionSurface>

  const rows = compareInstructionSurfaces(surfaces)
  const agentsRow = rows.find((row) => row.sourceKey === 'repo:AGENTS.md')
  assert.ok(agentsRow)
  assert.deepEqual(
    agentsRow.byAgent.map((entry) => [entry.agent, entry.presence]),
    [
      ['dsh', 'unknown'],
      ['codex', 'present'],
      ['claude-code', 'absent'],
    ],
  )
})

test('comparison sorts by code unit and retains the first occurrence of a source', () => {
  const rows = compareInstructionSurfaces({
    dsh: makeSurface('dsh', 'observed', [
      source('repo:ä', 'ä', 0), source('repo:Z', 'Z', 1), source('repo:ä', 'ä', 2),
    ]),
    codex: makeSurface('codex', 'predicted', []),
    'claude-code': makeSurface('claude-code', 'predicted', []),
  })
  assert.deepEqual(rows.map(row => [row.displayPath, row.byAgent[0]?.order]), [['Z', 1], ['ä', 0]])
})

test('report composes all adapters into one deterministic canonical result', async () => {
  const fixture = await createFixture('report')
  try {
    const repositoryRoot = path.join(fixture.root, 'repo')
    const cwd = path.join(repositoryRoot, 'pkg')
    await put(repositoryRoot, 'AGENTS.md', 'codex root')
    await put(repositoryRoot, 'CLAUDE.md', 'claude root')
    await mkdir(cwd, { recursive: true })

    const report = await buildSightlineReport(
      [
        new UnavailableDshAdapter(),
        new CodexAdapter({ codexHome: path.join(fixture.root, 'no-codex-home') }),
        new ClaudeCodeAdapter({ claudeHome: path.join(fixture.root, 'no-claude-home') }),
      ],
      { repositoryRoot, cwd },
    )

    assert.equal(report.schemaVersion, 1)
    assert.equal(report.surfaces.dsh.evidence, 'unavailable')
    assert.equal(report.surfaces.codex.evidence, 'predicted')
    assert.equal(report.surfaces['claude-code'].evidence, 'predicted')
    assert.deepEqual(
      report.divergences.map((row) => row.sourceKey),
      ['repo:AGENTS.md', 'repo:CLAUDE.md'],
    )
  } finally {
    await fixture.cleanup()
  }
})

test('path-key normalization is stable for Windows and POSIX spellings', () => {
  assert.equal(normalizePathForKey('packages\\api\\AGENTS.md'), 'packages/api/AGENTS.md')
  assert.equal(normalizePathForKey('packages/api/AGENTS.md'), 'packages/api/AGENTS.md')
  assert.equal(normalizePathForKey('one\\two/AGENTS.md', '/'), 'one\\two/AGENTS.md')
  assert.equal(normalizePathForKey('\\\\server\\share', '\\'), '//server/share')
})

function source(sourceKey: string, displayPath: string, order: number): InstructionSource {
  return {
    sourceKey,
    displayPath,
    scope: 'repository',
    order,
  }
}

function makeSurface(
  agent: AgentId,
  evidence: EffectiveInstructionSurface['evidence'],
  sources: readonly InstructionSource[],
): EffectiveInstructionSurface {
  return {
    agent,
    evidence,
    cwd: '/repo',
    resolverVersion: 'test',
    sources,
    diagnostics: [],
  }
}

async function createFixture(name: string): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(path.join(os.tmpdir(), `sightline-${name}-`))
  return {
    root,
    cleanup: async () => rm(root, { recursive: true, force: true }),
  }
}

async function put(root: string, relativePath: string, content: string): Promise<void> {
  const target = path.join(root, relativePath)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content, 'utf8')
}
