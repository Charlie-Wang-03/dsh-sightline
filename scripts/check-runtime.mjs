import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { ClaudeCodeAdapter, CodexAdapter } from '../dist/src/index.js'

const exec = promisify(execFile)
const plugin = new URL('../dist/src/index.js', import.meta.url).href
const dshRoot = path.resolve(process.env.SIGHTLINE_DSH_ROOT ?? fileURLToPath(new URL('../../deepseek-harness/', import.meta.url)))
const dshCli = path.join(dshRoot, 'apps/cli/lib/bin.js')
const { startMockLlmServer } = await import(pathToFileURL(path.join(dshRoot, 'packages/test-support/llm-mock-server/lib/index.js')).href)
const codex = process.env.SIGHTLINE_CODEX_BIN || 'codex'
const claude = process.env.SIGHTLINE_CLAUDE_BIN || (process.platform === 'win32' && process.env.APPDATA
  ? path.join(process.env.APPDATA, 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe') : 'claude')

const temporaryParent = path.resolve(os.tmpdir())
const root = await mkdtemp(path.join(temporaryParent, 'sightline-cli-'))
const repo = path.join(root, 'repo')
const cwd = path.join(repo, 'pkg')
const home = path.join(root, 'home')
const codexHome = path.join(home, '.codex')
const claudeHome = path.join(home, '.claude')
const dshHome = path.join(home, '.dsh')
const tmp = path.join(root, 'tmp')
const key = 'sightline-local-fixture'
const input = { repositoryRoot: repo, cwd }

// Start with an allowlist so provider credentials, user hooks and profile overrides aren't inherited.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|PROGRAMFILES.*|PROGRAMDATA|SYSTEMDRIVE)$/i.test(name)))
Object.assign(env, {
  HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeHome, DSH_HOME: dshHome,
  APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'),
  XDG_CONFIG_HOME: path.join(home, 'config'), XDG_CACHE_HOME: path.join(home, 'cache'),
  XDG_DATA_HOME: path.join(home, 'data'), XDG_STATE_HOME: path.join(home, 'state'),
  TMP: tmp, TEMP: tmp, TMPDIR: tmp, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
  NO_PROXY: '127.0.0.1,localhost', DISABLE_AUTOUPDATER: '1', DO_NOT_TRACK: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
})

async function run(exe, args, overrides = {}) {
  const { stdout } = await exec(exe, args, { cwd, env: { ...env, ...overrides }, windowsHide: true, timeout: 45000, maxBuffer: 12 * 1024 * 1024 })
  return stdout
}

async function put(dir, name, text) {
  const target = path.join(dir, name)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text)
}

async function checkCodex() {
  console.log((await run(codex, ['--version'])).trim())
  await put(codexHome, 'AGENTS.override.md', ' \n')
  await put(codexHome, 'AGENTS.md', 'SLFIX_CODEX_GLOBAL')
  await put(repo, 'AGENTS.md', 'SLFIX_SHADOWED')
  await put(cwd, 'TEAM.md', 'ΩQ_SL_TAIL')
  // The prefix can end inside a UTF-8 character. Codex then emits a replacement character.
  for (const [body, budget, rootPrefix, nestedPrefix] of [
    [' \n', 32, '', 'ΩQ_SL_TAIL'], ['麭A', 0, '', ''], ['麭A', 2, '�', ''],
    ['麭A', 4, '麭A', ''], ['麭A', 5, '麭A', '�'], ['麭A', 6, '麭A', 'Ω'], ['麭A', 7, '麭A', 'ΩQ'],
  ]) {
    await put(repo, 'AGENTS.override.md', body)
    const prompt = await run(codex, ['debug', 'prompt-input', '-c', 'project_doc_fallback_filenames=["TEAM.md"]',
      '-c', 'project_doc_max_bytes=' + budget, 'Sightline fixture'])
    assert.ok(prompt.includes('SLFIX_CODEX_GLOBAL') && !prompt.includes('SLFIX_SHADOWED'), 'Codex precedence')
    for (const token of ['麭', '麭A', '�', 'Ω', 'ΩQ', '_SL_TAIL']) {
      assert.equal(prompt.includes(token), (rootPrefix + nestedPrefix).includes(token), 'Codex prefix at budget ' + budget + ': ' + token)
    }
    const offsets = ['SLFIX_CODEX_GLOBAL', rootPrefix, nestedPrefix].filter(Boolean).map(text => prompt.indexOf(text))
    assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b), 'Codex instruction order')
    const surface = await new CodexAdapter({ codexHome, fallbackFilenames: ['TEAM.md'], maxProjectBytes: budget }).resolve(input)
    const expected = ['global:codex:AGENTS.md']
    if (rootPrefix) expected.push('repo:AGENTS.override.md')
    if (nestedPrefix) expected.push('repo:pkg/TEAM.md')
    assert.deepEqual(surface.sources.map(source => source.sourceKey), expected)
  }
  console.log('Codex passed seven precedence and byte-budget cases.')
}

// Capture the startup envelope and answer the Anthropic Messages protocol on loopback.
async function checkClaude() {
  console.log((await run(claude, ['--version'])).trim())
  const memories = [
    [claudeHome, 'CLAUDE.md'], [repo, 'CLAUDE.md'], [repo, '.claude/CLAUDE.md'],
    [repo, '.claude/rules/team.md'], [repo, 'CLAUDE.local.md'], [cwd, 'CLAUDE.md'], [cwd, '.claude/rules/team.md'],
  ]
  for (const [index, [dir, name]] of memories.entries()) await put(dir, name, 'SLFIX_MEMORY_' + index)
  await put(cwd, 'CLAUDE.local.md', ' \r\n')
  await put(cwd, '.claude/rules/conditional.md', '---\npaths: ["src/**"]\n---\nSLFIX_DEFERRED')
  const envelopes = []
  const server = http.createServer(async (req, res) => {
    if (req.url?.startsWith('/v1/messages/count_tokens')) {
      res.setHeader('Content-Type', 'application/json')
      res.end('{"input_tokens":32}')
      return
    }
    if (req.url?.split('?')[0] !== '/v1/messages') { res.writeHead(404).end(); return }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const data = JSON.parse(Buffer.concat(chunks))
    envelopes.push(JSON.stringify([data.system, data.messages]))
    const message = { id: 'msg_fixture', type: 'message', role: 'assistant', model: data.model, content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 32, output_tokens: 0 } }
    const content = { type: 'text', text: 'fixture complete' }
    if (!data.stream) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ...message, content: [content], stop_reason: 'end_turn' }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const events = [
      { type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content.text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ]
    for (const event of events) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
    res.end()
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    await run(claude, ['-p', '--no-session-persistence', '--strict-mcp-config', '--tools', '', '--model', 'sonnet', 'Sightline fixture'],
      { ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port, ANTHROPIC_API_KEY: key })
    const actual = envelopes.find(text => text.includes('SLFIX_MEMORY_'))
    assert.ok(actual, 'missing Claude startup request')
    assert.deepEqual(actual.match(/SLFIX_MEMORY_\d+/g), memories.map((_, i) => 'SLFIX_MEMORY_' + i))
    assert.ok(!actual.includes('SLFIX_DEFERRED'), 'conditional rule appeared at startup')
    const predicted = await new ClaudeCodeAdapter({ claudeHome }).resolve(input)
    assert.deepEqual(predicted.sources.map(source => source.displayPath), memories.map(([dir, name]) =>
      dir === claudeHome ? '~/.claude/CLAUDE.md' : path.relative(repo, path.join(dir, name)).split(path.sep).join('/')))
    assert.deepEqual(predicted.uncertainSourceKeys, ['repo:pkg/.claude/rules/conditional.md'])
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  console.log('Claude passed startup order and conditional-rule checks.')
}

async function checkDsh(afterEdit) {
  const mock = await startMockLlmServer({ sequence: ['tool_call_success', 'success'], repeatLast: true,
    toolName: 'sightline', toolArguments: JSON.stringify(afterEdit ? { compareTo: '.' } : {}), successText: 'fixture complete', apiKey: key })
  try {
    const patch = path.join(root, 'fixture.patch.yml')
    await writeFile(patch, JSON.stringify([{ insert: [{ id: 'sightline', name: plugin,
      config: { codexHome, claudeHome, codexFallbackFilenames: ['TEAM.md'], codexMaxProjectBytes: 6 } }] }]))
    await run(process.execPath, [dshCli, '--profile', 'headless', '--patch', patch, 'Use sightline.'],
      { DEEPSEEK_API_KEY: key, DEEPSEEK_BASE_URL: mock.baseURL + '/v1' })
    const requests = mock.requests.map(record => record.body)
    const messages = requests.flatMap(request => request.messages ?? [])
    const table = messages.find(message => message.role === 'tool' && message.content?.includes('DSH (Observed)'))?.content
    assert.equal(typeof table, 'string', 'DSH did not return an observed Sightline report')
    assert.match(table, /Codex \(Predicted\) \| Claude \(Predicted\)/)
    assert.match(table, /\| AGENTS\.md \| ● \| Selected instead: AGENTS\.override\.md \|/)
    assert.match(table, /\| pkg\/TEAM\.md \|[^|]*\| ● Partial: 2 \/ 11 bytes \|/)
    assert.match(table, /\| pkg\/\.claude\/rules\/conditional\.md \|[^|]*\|[^|]*\| \? Deferred until a matching file is read \|/)
    assert.equal(table.includes('| pkg/AGENTS.local.md | ● |'), afterEdit)
    if (afterEdit) {
      assert.match(table, /Directory comparison: pkg → \./)
      assert.match(table, /### DSH \(Observed → Unavailable\)\n\nDirectory change unknown\./)
      assert.match(table, /Removed: pkg\/TEAM\.md/)
      assert.match(table, /unknown → absent: pkg\/\.claude\/rules\/conditional\.md/)
    } else {
      assert.ok(!table.includes('Directory comparison'))
    }
    const initial = JSON.stringify(requests.find(request => request.tools?.some(tool => tool.function?.name === 'sightline'))?.messages)
    assert.ok(initial?.includes('SLFIX_SHADOWED'), 'missing DSH root instruction on the wire')
    assert.equal(initial.includes('SLFIX_FRESH'), afterEdit)
    assert.ok(!table.includes('SLFIX_') && !table.includes(root))
  } finally {
    await mock.close()
  }
}

try {
  for (const dir of [cwd, home, dshHome, env.APPDATA, env.LOCALAPPDATA, tmp]) await mkdir(dir, { recursive: true })
  await run('git', ['init', '--quiet', repo])
  await checkCodex()
  await checkClaude()
  const manifest = JSON.parse(await readFile(path.join(dshRoot, 'apps/cli/package.json'), 'utf8'))
  console.log('DSH ' + manifest.version)
  await checkDsh(false)
  await put(cwd, 'AGENTS.local.md', 'SLFIX_FRESH')
  await checkDsh(true)
  console.log('DSH passed the file explanations, fresh-session and directory comparison checks.')
} finally {
  if (path.dirname(root) !== temporaryParent || !path.basename(root).startsWith('sightline-cli-')) throw Error('Unexpected fixture path')
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
