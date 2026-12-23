import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { relativeInside } from '../../../scripts/relative-inside.mjs'
import { paramFields, variantFields } from '../src/adapters/codex/type-fields.js'
import { execTool } from '../src/tool-run.js'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const ADAPTER = join(ROOT, 'packages/agent-host/src/adapters/codex')
const CONTRACT = join(ADAPTER, 'protocol-contract.json')
const flag = (name) => process.argv.includes(name)
const WRITE = !process.argv.some((a) => a.startsWith('--check'))
const CHECK_CONTRACT = WRITE || flag('--check') || flag('--check-contract')
const CHECK_TYPES = flag('--check') || flag('--check-types')
const MANIFEST = join(ADAPTER, 'protocol-types.sha256')
const DEST = join(ADAPTER, 'generated')

const codex = async (args, timeoutMs) => (await execTool('codex', args, { timeoutMs, maxBuffer: 64 * 1024 * 1024 })).stdout

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

const contract = JSON.parse(readFileSync(CONTRACT, 'utf8'))
let version = ''
const tmp = mkdtempSync(join(tmpdir(), 'codex-bindings-'))
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))

try {
  version = (await codex(['--version'], 30_000)).trim()
  await codex(['app-server', 'generate-ts', '--out', tmp], 300_000)
} catch (e) {
  console.error('[codex] type generation failed — check whether the codex CLI is installed:', e.message)
  process.exit(1)
}

function literalsIn(dir) {
  const found = new Set()
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name.endsWith('.ts')) {
        for (const m of readFileSync(p, 'utf8').matchAll(/"([a-zA-Z][a-zA-Z0-9/._-]*)"/g)) found.add(m[1])
      }
    }
  }
  walk(dir)
  return found
}

const literals = literalsIn(tmp)

const groups = [
  ['clientRequests', 'client request'],
  ['clientNotifications', 'client notification'],
  ['serverNotifications', 'server notification'],
  ['serverRequests', 'server request (approval)'],
  ['threadItemTypes', 'thread item type'],
  ['approvalDecisions', 'approval decision value'],
  ['approvalPolicies', 'approval policy value'],
  ['mcpToolApprovalModes', 'MCP tool approval mode'],
]

const missing = []
for (const [key, label] of groups) {
  for (const name of contract[key] ?? []) {
    if (!literals.has(name)) missing.push(`${label}: ${name}`)
  }
}

const sources = new Map()
const collect = (d) => {
  for (const entry of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, entry.name)
    if (entry.isDirectory()) collect(p)
    else if (entry.name.endsWith('.ts')) sources.set(entry.name.slice(0, -3), readFileSync(p, 'utf8'))
  }
}
collect(tmp)

for (const [method, spec] of Object.entries(contract.requestParams ?? {})) {
  const src = sources.get(spec.type)
  if (!src) {
    missing.push(`request param type: ${spec.type} (${method})`)
    continue
  }
  const fields = paramFields(src)
  if (!fields) {
    missing.push(`could not read the request param type: ${spec.type} (${method})`)
    continue
  }
  const sent = new Set(spec.send)
  for (const f of fields) {
    if (f.required && !sent.has(f.name)) missing.push(`${method}: does not send the required param '${f.name}'`)
  }
  const known = new Set(fields.map((f) => f.name))
  for (const name of sent) {
    if (!known.has(name)) missing.push(`${method}: '${name}' is not in ${spec.type} (did the name change?)`)
  }
}

for (const [type, names] of Object.entries(contract.responseFields ?? {})) {
  const src = sources.get(type)
  const fields = src ? paramFields(src) : null
  if (!fields) {
    missing.push(`response type: ${type}`)
    continue
  }
  const known = new Set(fields.map((f) => f.name))
  for (const name of names) {
    if (!known.has(name)) missing.push(`${type}: no field '${name}' (did the name change?)`)
  }
}
for (const [type, variants] of Object.entries(contract.variantFields ?? {})) {
  const src = sources.get(type)
  if (!src) {
    missing.push(`response type: ${type}`)
    continue
  }
  for (const [tag, names] of Object.entries(variants)) {
    const fields = variantFields(src, tag)
    if (!fields) {
      missing.push(`${type}: no variant "${tag}" that can be read`)
      continue
    }
    const known = new Set(fields.map((f) => f.name))
    for (const name of names) {
      if (!known.has(name)) missing.push(`${type} "${tag}": no field '${name}' (did the name change?)`)
    }
  }
}
for (const [type, values] of Object.entries(contract.enumValues ?? {})) {
  const src = sources.get(type)
  if (!src) {
    missing.push(`enum type: ${type}`)
    continue
  }
  for (const v of values) {
    if (!src.includes(`"${v}"`)) missing.push(`${type}: no value "${v}"`)
  }
}

const committed = new Map()
function importedFromGenerated(dir) {
  const found = new Set()
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const full = join(entry.parentPath, entry.name)
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || relativeInside(DEST, full) !== null) continue
    for (const m of readFileSync(full, 'utf8').matchAll(/(?:from|import\()\s*'(\.[^']*\/generated\/[^']+?)(?:\.js)?'/g)) {
      found.add(relative(DEST, resolve(dirname(full), m[1])).split('\\').join('/'))
    }
  }
  return [...found]
}
{
  const roots = importedFromGenerated(join(ROOT, 'packages/agent-host/src'))
  for (const [union, key] of [['ServerNotification', 'serverNotifications'], ['ServerRequest', 'serverRequests']]) {
    const src = readFileSync(join(tmp, `${union}.ts`), 'utf8')
    for (const method of contract[key] ?? []) {
      const quoted = method.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      const m = new RegExp(`"method": "${quoted}",[^}]*?"?params"?: (\\w+)`).exec(src)
      const name = m?.[1]
      const from = name ? new RegExp(`import type \\{ ${name} \\} from "\\./([^"]+)"`).exec(src)?.[1] : undefined
      if (!from) missing.push(`${union}: no params type for ${method}`)
    }
  }
  const visit = (file) => {
    if (committed.has(file)) return
    const path = join(tmp, `${file}.ts`)
    if (!existsSync(path)) {
      missing.push(`generated type: ${file}`)
      return
    }
    const text = readFileSync(path, 'utf8')
    committed.set(file, text)
    for (const m of text.matchAll(/from "(\.[^"]+)"/g)) visit(join(dirname(file), m[1]).split('\\').join('/'))
  }
  for (const root of roots) visit(root)
}
const stale = []
const committedNow = () => {
  const out = new Map()
  if (!existsSync(DEST)) return out
  for (const entry of readdirSync(DEST, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
    const full = join(entry.parentPath, entry.name)
    out.set(relative(DEST, full).split('\\').join('/').slice(0, -3), readFileSync(full, 'utf8'))
  }
  return out
}
if (CHECK_TYPES) {
  const now = committedNow()
  for (const [file, text] of committed) {
    if (!now.has(file)) stale.push(`generated/${file}.ts: not committed`)
    else if (now.get(file) !== text) stale.push(`generated/${file}.ts: differs from what Codex makes now`)
  }
  for (const file of now.keys()) if (!committed.has(file)) stale.push(`generated/${file}.ts: no longer read by the adapter`)
}

if (CHECK_CONTRACT && missing.length > 0) {
  console.error(
    `[codex] the protocol has changed (${version}). ${missing.length} item(s) we depend on have disappeared:\n  ` +
      missing.join('\n  ') +
      '\n→ update adapters/codex to match the new protocol, and refresh protocol-contract.json.',
  )
  process.exit(1)
}
if (stale.length > 0) {
  const made = existsSync(MANIFEST) ? (/^# (.+)$/m.exec(readFileSync(MANIFEST, 'utf8'))?.[1] ?? 'an unknown version') : 'an unknown version'
  console.error(
    `[codex] generated/ does not hold the types the adapter reads as ${version} makes them (committed: ${made}). ${stale.length} file(s):\n  ` +
      stale.join('\n  ') +
      `\n→ run pnpm codex:bindings with ${version} and commit generated/; fix what the build then says about the adapter.`,
  )
  process.exit(1)
}

if (WRITE) {
  rmSync(DEST, { recursive: true, force: true })
  for (const [file, text] of committed) {
    mkdirSync(dirname(join(DEST, file)), { recursive: true })
    writeFileSync(join(DEST, `${file}.ts`), text)
  }
  const lines = [...committed].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, text]) => `${sha256(text)}  generated/${file}.ts`)
  writeFileSync(MANIFEST, [`# ${version}`, ...lines].join('\n') + '\n')
  console.log(`[codex] contract verified (${version}) · wrote the ${committed.size} types the adapter is compiled against into generated/ (commit them)`)
} else {
  if (CHECK_TYPES && !CHECK_CONTRACT) {
    console.log(`[codex] generated/ holds the ${committed.size} types the adapter reads as ${version} makes them`)
    process.exit(0)
  }
  console.log(
    `[codex] contract verified (${version}) — all ${groups.reduce((n, [k]) => n + contract[k].length, 0)} dependent item(s) + ` +
      `${Object.keys(contract.requestParams ?? {}).length} request param set(s) + ` +
      `${Object.keys(contract.responseFields ?? {}).length + Object.keys(contract.variantFields ?? {}).length} response type(s) + ` +
      `${Object.keys(contract.enumValues ?? {}).length} enum(s) match` +
      (CHECK_TYPES ? `, and generated/ holds the ${committed.size} types the adapter reads as Codex makes them` : ''),
  )
}

if (!existsSync(CONTRACT)) process.exit(1)
