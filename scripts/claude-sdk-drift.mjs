import { permissionModeFindings } from './claude-permission-probe.mjs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ADAPTER = join(ROOT, 'packages/agent-host/src/adapters/claude')
const PKG = '@anthropic-ai/claude-agent-sdk'

const EXPORTS = [
  'query',
  'resolveSettings',
  'createSdkMcpServer',
  'tool',
  'listSessions',
  'getSessionMessages',
]

const TYPED = [
  'interrupt',
  'interrupt_receipt_v1',
  'interrupt_cancel_queued_v1',
  'user_message_uuid',
  'user_message_uuids',
  'command_lifecycle',
  'supportedCommands',
  'getContextUsage',
  'supportedModels',
  'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET',
  'pathToClaudeCodeExecutable',
  'includePartialMessages',
  'mcpServers',
  'settingSources',
  'crossSessionInbound',
  'disallowedTools',
  'systemPrompt',
  'resume',
  'canUseTool',
  'permissionMode',
  'spawnClaudeCodeProcess',
  'bypassPermissions',
  'includeProgrammatic',
  'sessionId',
  'customTitle',
  'firstPrompt',
  'lastModified',
  'gitBranch',
  'displayName',
  'supportsEffort',
  'supportedEffortLevels',
  'argumentHint',
  'totalTokens',
  'maxTokens',
  'thinking_delta',
  'estimated_tokens',
  'subscription_type',
  'rate_limits',
  'resets_at',
  'updatedInput',
  'slash_commands',
  'isSynthetic',
  'message_start',
  'active_goal',
  'last_reason',
  'tool_use_result',
  'scheduledFor',
  'delaySeconds',
  'humanSchedule',
]

const HISTORY = [
  { type: 'user', uuid: 'a', parentUuid: null, message: { role: 'user', content: 'a' }, origin: { kind: 'task-notification' } },
  { type: 'attachment', uuid: 'b', parentUuid: 'a', attachment: { type: 'queued_command', prompt: 'b', source_uuid: 'c', commandMode: 'prompt' } },
]

async function historyFindings(getSessionMessages, tmp) {
  const id = '00000000-0000-4000-8000-000000000001'
  const folder = join(tmp, 'config', 'projects', '-p')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, `${id}.jsonl`), HISTORY.map((l) => `${JSON.stringify({ ...l, sessionId: id, cwd: '/p' })}\n`).join(''))
  process.env.CLAUDE_CONFIG_DIR = join(tmp, 'config')
  const [byTheCli, midTurn] = await getSessionMessages(id, { dir: '/p' })
  return [
    ...(byTheCli?.origin?.kind === 'task-notification' ? [] : ['history: a line no longer says its origin']),
    ...(midTurn?.isQueuedCommand === true && midTurn.uuid === 'c' ? [] : ['history: a message taken in during a turn is no longer isQueuedCommand under the id it was sent with']),
  ]
}

const words = (text) => text.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []

function filesIn(dir, suffixes) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...filesIn(p, suffixes))
    else if (suffixes.some((s) => entry.name.endsWith(s))) out.push(p)
  }
  return out
}

function identifierSet(files) {
  const found = new Set()
  for (const f of files) for (const w of words(readFileSync(f, 'utf8'))) found.add(w)
  return found
}

const adapterSource = identifierSet(
  readdirSync(ADAPTER)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => join(ADAPTER, f)),
)
const stale = [...EXPORTS, ...TYPED].filter((n) => !adapterSource.has(n))
if (stale.length > 0) {
  console.error(
    `[claude-sdk] contract is stale — ${stale.length} name(s) no longer appear in adapters/claude:\n  ` +
      stale.join('\n  ') +
      '\n→ the adapter stopped depending on these; remove them from scripts/claude-sdk-drift.mjs.',
  )
  process.exit(1)
}

const spec = process.argv[2] ?? 'latest'

const tmp = mkdtempSync(join(tmpdir(), 'claude-sdk-drift-'))
try {
  try {
    execFileSync(
      'npm',
      ['install', '--prefix', '.', '--no-audit', '--no-fund', '--loglevel=error', `${PKG}@${spec}`],
      { cwd: tmp, stdio: 'pipe', shell: process.platform === 'win32' },
    )
  } catch (e) {
    console.error(`[claude-sdk] could not install ${PKG}@${spec}:`, e.message)
    process.exit(1)
  }

  const sdkDir = join(tmp, 'node_modules', PKG)
  const version = JSON.parse(readFileSync(join(sdkDir, 'package.json'), 'utf8')).version

  const missing = []

  let mod
  try {
    mod = await import(pathToFileURL(createRequire(join(tmp, 'x.js')).resolve(PKG)).href)
  } catch (e) {
    console.error(`[claude-sdk] importing ${PKG}@${version} threw — the adapter would too:`, e.message)
    process.exit(1)
  }
  for (const name of EXPORTS) {
    if (typeof mod[name] !== 'function') missing.push(`export: ${name}`)
  }

  const typed = identifierSet(filesIn(sdkDir, ['.d.ts']))
  for (const name of TYPED) {
    if (!typed.has(name)) missing.push(`typed surface: ${name}`)
  }

  if (typeof mod.query === 'function') missing.push(...permissionModeFindings(mod.query, tmp))

  if (typeof mod.getSessionMessages === 'function') missing.push(...(await historyFindings(mod.getSessionMessages, tmp)))

  if (missing.length > 0) {
    console.error(
      `[claude-sdk] the SDK moved (${version}). ${missing.length} thing(s) we depend on are gone:\n  ` +
        missing.join('\n  ') +
        '\n→ adapt packages/agent-host/src/adapters/claude and update scripts/claude-sdk-drift.mjs.',
    )
    process.exit(1)
  }

  console.log(
    `[claude-sdk] contract holds (${version}) — ${EXPORTS.length} exports, ${TYPED.length} typed names present; explicit permission modes reach the CLI unchanged (no CLI started)`,
  )
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
