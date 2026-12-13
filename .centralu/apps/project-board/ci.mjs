import { shutdownAt } from './run-failure.mjs'

const MAX_LINE = 300

export const clip = (s, n = MAX_LINE) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

function yamlLines(text) {
  const out = []
  let block = -1
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const indent = raw.match(/^ */)[0].length
    if (block >= 0) {
      if (!raw.trim() || indent > block) continue
      block = -1
    }
    const t = stripComment(raw).trim()
    if (!t) continue
    out.push({ indent, text: t })
    if (/:\s*[|>][-+0-9]*$/.test(t)) block = indent
  }
  return out
}

function stripComment(line) {
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") quote = c
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i)
  }
  return line
}

const unquote = (s) => String(s ?? '').trim().replace(/^(['"])(.*)\1$/, '$2')
const keyValue = (t) => {
  const m = /^(-\s+)?([\w.-]+):(?:\s+(.*))?$/.exec(t)
  return m ? { dash: !!m[1], key: m[2], value: m[3] === undefined ? '' : m[3] } : null
}
const inlineList = (v) => (/^\[.*\]$/.test(v) ? v.slice(1, -1).split(',').map(unquote).filter(Boolean) : null)

function matrixRows(lines) {
  if (!lines.length) return []
  const top = lines[0].indent
  const axes = []
  const includes = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.indent !== top) continue
    const kv = keyValue(l.text)
    if (!kv) continue
    const deeper = []
    for (let k = i + 1; k < lines.length && lines[k].indent > top; k++) deeper.push(lines[k])
    if (kv.key === 'exclude') continue
    if (kv.key === 'include') {
      let row = null
      let rowIndent = -1
      for (const d of deeper) {
        if (d.text.startsWith('- ')) {
          row = {}
          includes.push(row)
          rowIndent = d.indent + 2
          const e = keyValue(d.text)
          if (e && e.value) row[e.key] = unquote(e.value)
        } else if (row && d.indent === rowIndent) {
          const e = keyValue(d.text)
          if (e && e.value && !/^[|>]/.test(e.value)) row[e.key] = unquote(e.value)
        }
      }
      continue
    }
    const values = inlineList(kv.value) ?? (kv.value ? [unquote(kv.value)] : deeper.filter((d) => d.text.startsWith('- ')).map((d) => unquote(d.text.slice(2))))
    if (values.length) axes.push([kv.key, values])
  }
  let rows = axes.length ? [{}] : []
  for (const [key, values] of axes) rows = rows.flatMap((r) => values.map((v) => ({ ...r, [key]: v })))
  const axisKeys = axes.map(([k]) => k)
  for (const inc of includes) {
    const fits = rows.filter((r) => axisKeys.every((k) => !(k in inc) || inc[k] === r[k]) && axisKeys.some((k) => k in inc))
    if (fits.length) for (const r of fits) Object.assign(r, inc)
    else rows.push({ ...inc })
  }
  return rows
}

export function workflowCheckNames(text) {
  const lines = yamlLines(text)
  const j = lines.findIndex((l) => l.indent === 0 && l.text === 'jobs:')
  if (j < 0) return { names: [], unresolved: [], jobs: {} }
  const body = []
  for (let i = j + 1; i < lines.length && lines[i].indent > 0; i++) body.push(lines[i])
  if (!body.length) return { names: [], unresolved: [], jobs: {} }
  const jobIndent = body[0].indent
  const jobs = []
  for (const l of body) {
    if (l.indent === jobIndent) {
      const kv = keyValue(l.text)
      if (kv && !kv.dash) jobs.push({ id: kv.key, lines: [] })
    } else jobs.at(-1)?.lines.push(l)
  }
  const names = []
  const unresolved = []
  const byJob = {}
  for (const job of jobs) {
    const inner = job.lines[0]?.indent
    let name = null
    let rows = []
    for (let i = 0; i < job.lines.length; i++) {
      const l = job.lines[i]
      if (l.indent !== inner) continue
      const kv = keyValue(l.text)
      if (kv?.key === 'name') name = unquote(kv.value)
      if (kv?.key === 'strategy') {
        const strategy = []
        for (let k = i + 1; k < job.lines.length && job.lines[k].indent > inner; k++) strategy.push(job.lines[k])
        const m = strategy.findIndex((s) => s.text === 'matrix:' && s.indent === strategy[0].indent)
        if (m >= 0) {
          const matrix = []
          for (let k = m + 1; k < strategy.length && strategy[k].indent > strategy[m].indent; k++) matrix.push(strategy[k])
          rows = matrixRows(matrix)
        }
      }
    }
    if (!name) {
      if (rows.length) unresolved.push(job.id)
      else (names.push(job.id), (byJob[job.id] = [job.id]))
      continue
    }
    if (!name.includes('${{')) {
      if (rows.length) unresolved.push(job.id)
      else (names.push(name), (byJob[job.id] = [name]))
      continue
    }
    if (!rows.length) {
      unresolved.push(job.id)
      continue
    }
    const got = []
    for (const row of rows) {
      let ok = true
      const filled = name.replace(/\$\{\{\s*matrix\.([\w-]+)\s*\}\}/g, (_, k) => {
        if (row[k] === undefined) ok = false
        return row[k] ?? ''
      })
      if (ok && !filled.includes('${{')) names.push(filled), got.push(filled)
      else {
        unresolved.push(job.id)
        break
      }
    }
    if (got.length === rows.length) byJob[job.id] = got
  }
  return { names: [...new Set(names)], unresolved: [...new Set(unresolved)], jobs: byJob }
}

export const doneStatus = (c) => (c.conclusion ? 'completed' : c.status)

const PASSED = new Set(['success', 'neutral', 'skipped'])
const PENDING_STATUS = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending'])

function checkState(c) {
  if (c.kind === 'status') {
    if (c.state === 'success') return 'passed'
    if (c.state === 'pending') return 'pending'
    return 'failed'
  }
  if (c.status !== 'completed' || PENDING_STATUS.has(c.status)) return 'pending'
  if (c.conclusion === 'cancelled') return 'cancelled'
  return PASSED.has(c.conclusion) ? 'passed' : 'failed'
}

function latestByName(reported) {
  const newer = (c, prev) => String(c.at ?? '') > String(prev.at ?? '') || (String(c.at ?? '') === String(prev.at ?? '') && (c.id ?? 0) > (prev.id ?? 0))
  const newest = (list) => list.reduce((a, c) => (newer(c, a) ? c : a))
  const cancelled = (c) => checkState(c) === 'cancelled'
  const named = new Map()
  for (const c of reported) named.set(c.name, [...(named.get(c.name) ?? []), c])
  const by = new Map()
  for (const [name, list] of named) {
    const top = newest(list)
    const results = list.filter((c) => !cancelled(c) && c.conclusion !== 'skipped')
    by.set(name, cancelled(top) && results.length ? newest(results) : top)
  }
  return by
}

export function evaluateChecks({ required, reported, alsoReported = false }) {
  const latest = latestByName(reported ?? [])
  const names = required && required.length ? [...new Set([...required, ...(alsoReported ? latest.keys() : [])])] : [...latest.keys()]
  const rows = names.map((name) => {
    const c = latest.get(name)
    return c ? { name, state: checkState(c), check: c } : { name, state: 'missing', check: null }
  })
  const others = [...latest.values()].filter((c) => !names.includes(c.name)).map((c) => ({ name: c.name, state: checkState(c), check: c }))
  const count = (s) => rows.filter((r) => r.state === s).length
  let verdict
  if (latest.size === 0) verdict = 'none'
  else if (!names.length) verdict = 'none'
  else if (count('failed')) verdict = 'failing'
  else if (count('cancelled')) verdict = 'cancelled'
  else if (count('pending') || count('missing')) verdict = 'pending'
  else verdict = 'green'
  return {
    verdict,
    rows,
    others,
    counts: { passed: count('passed'), failed: count('failed'), cancelled: count('cancelled'), pending: count('pending'), missing: count('missing'), total: rows.length },
  }
}

export const unpassedRow = (r) => r.state === 'failed' || r.state === 'cancelled'

export const endedUnpassed = (verdict) => verdict === 'failing' || verdict === 'cancelled'

export function ranTier(checks, name) {
  if (!name) return 'full'
  const c = [...(checks?.rows ?? []), ...(checks?.others ?? [])].find((r) => r.name === name)?.check
  if (!c || c.kind !== 'run' || c.status !== 'completed') return null
  return c.conclusion === 'success' ? 'full' : 'quick'
}

export const SAME_TREE_NOTE = /^Ran no job: run (\d+) on \S+ passed the full tier on this exact tree\.$/

export const standsForTree = (r, { repo, tree, workflows }) =>
  r?.event === 'workflow_dispatch' && r.status === 'completed' && r.conclusion === 'success' && workflows.includes(r.path) && r.head_repository?.full_name === repo && r.head_commit?.tree_id === tree

export const quickTierReason = (n, branch) =>
  `${n} ran only the quick tier of CI, and nothing lands without a full run on what lands. Queue it with queue_merge, which lands it through a batch built on main (after the fast tier where project.json ci.landTier is quick, #1259), or start the full tier on its branch (gh workflow run build.yml --ref ${branch ?? '<branch>'}) and try again once that run is green.`

export const canMerge = (permissions) => permissions?.admin === true || permissions?.maintain === true

export const NO_PERMISSION = Object.freeze({
  action: 'refuse',
  kind: 'permission',
  reason:
    "The GitHub account gh is logged in as has no maintain or admin permission on this repository, and merging is the maintainer's act (#386). Mark it ready for review instead (mark_ready); the maintainer merges.",
})

const ATTRIBUTION = [/^\s*co-authored-by\s*:/i, /^[^\p{L}\p{N}]*generated (?:with|by)\b/iu]

export const attributionLines = (text) =>
  String(text ?? '')
    .split(/\r?\n/)
    .filter((l) => ATTRIBUTION.some((re) => re.test(l)))

export function stripAttribution(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((l) => !ATTRIBUTION.some((re) => re.test(l)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function summarizeDescription(description) {
  const text = String(description ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r\n/g, '\n')
  const parts = text.split(/^##\s+(.+)$/m)
  if (parts.length < 3) return text.trim()
  const sections = new Map()
  for (let i = 1; i < parts.length; i += 2) sections.set(parts[i].trim().toLowerCase(), parts[i + 1].trim())
  const keep = ['why', 'what changed', 'closes'].map((k) => sections.get(k)).filter(Boolean)
  return keep.length ? keep.join('\n\n') : text.trim()
}

export function squashMessage({ number, title, body, description }) {
  const subject = stripAttribution(`${String(title ?? '').trim()} (#${number})`).split('\n')[0]
  const text = body !== undefined && body !== null && String(body).trim() ? String(body) : summarizeDescription(description)
  return { subject, body: stripAttribution(text) }
}

const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const ANSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g')
const STAMP = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/

export const cleanLog = (text) => {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(ANSI, '').replace(STAMP, ''))
  const cut = shutdownAt(lines)
  return cut < 0 ? lines : lines.slice(0, cut + 1)
}

const FAILS = [
  /^\s*FAIL\s+\S/,
  /^\s*(?:×|✗|✘|❌)\s+\S/,
  /^\s*test\s+\S+\s+\.\.\.\s+FAILED\b/,
  /^\s*\d+\)\s+\[[^\]]+\]\s+›/,
  /\berror\s+TS\d+:/,
  /^\s*\d+:\d+\s+error\s+/,
]
export const isTestFailure = (line) => FAILS.some((re) => re.test(line))
const BUNDLE_ERROR = /^\s*failed to bundle project:/
const ERROR = /^\s*(?:→\s+\S|(?:[A-Z]\w*)?Error\b:?|AssertionError|thread '.*' panicked|panicked at|Caused by:|expected\b|failed to bundle project:)/

export function failureLineIndex(lines) {
  const runners = [
    [/^\s*FAIL\s+\S/, /^\s*(?:×|✗|❌)\s+\S/],
    [/^\s*\d+\)\s+\[[^\]]+\]\s+›/, /^\s*✘\s+\S/],
    [
      /^\s*(?:---- .+ stdout ----|thread .*panicked\b|panicked at\b)/,
      /^\s*test\s+\S+\s+\.\.\.\s+FAILED\b/,
    ],
    [/\berror\s+TS\d+:/],
    [/^\s*\d+:\d+\s+error\s+/],
    [BUNDLE_ERROR],
  ]
  const candidates = runners.map((markers) => {
    for (const marker of markers) {
      const at = lines.findIndex((line) => marker.test(line))
      if (at >= 0) return at
    }
    return -1
  }).filter((at) => at >= 0)
  if (candidates.length) return Math.min(...candidates)
  return lines.findIndex((line) => ERROR.test(line) || /^\s*##\[error\]/.test(line))
}

export function firstFailure(log) {
  const lines = cleanLog(log)
  for (const re of FAILS) {
    const at = lines.findIndex((l) => re.test(l))
    if (at < 0) continue
    const line = lines[at]
    let error = null
    const cargo = /^\s*test\s+(\S+)\s+\.\.\.\s+FAILED/.exec(line)
    if (cargo) {
      const p = lines.findIndex((l) => l.includes(`'${cargo[1]}'`) && /panicked/.test(l))
      if (p >= 0) error = [lines[p], lines[p + 1]].filter((x) => x && x.trim()).join(' ')
    } else {
      for (let k = at + 1; k < Math.min(lines.length, at + 60); k++) {
        if (ERROR.test(lines[k])) {
          error = lines[k]
          break
        }
      }
    }
    return { line: clip(line), error: error ? clip(error) : null }
  }
  const bundle = lines.find((line) => BUNDLE_ERROR.test(line))
  if (bundle) return { line: null, error: clip(bundle) }
  const telling = firstStepError(lines)
  return telling ? { line: null, error: clip(telling) } : { line: null, error: null }
}

const STEP_ERROR = /^\s*(?:E: \S|(?:[A-Z]\w*)?Error\b:?|fatal: |npm ERR! |ERR_PNPM_\w+|ERROR\b|error: |curl: \(\d+\)|Failed to \S)/

export function firstStepError(lines) {
  const w = firstStepWindow(lines)
  if (!w) return null
  const at = stepErrorAt(lines, w)
  return at < w.end ? lines[at].trim() : lines[w.end].slice(9)
}

function stepErrorAt(lines, w) {
  const at = lines.slice(w.start, w.end).findIndex((l) => STEP_ERROR.test(l))
  return at < 0 ? w.end : w.start + at
}

function firstStepWindow(lines) {
  const end = lines.findIndex((l) => l.startsWith('##[error]'))
  if (end < 0) return null
  let start = end
  while (start > 0 && !lines[start].startsWith('##[group]Run ')) start--
  return { start, end }
}

export function failureText(log) {
  const lines = cleanLog(log)
  const w = firstStepWindow(lines)
  return w ? lines.slice(stepErrorAt(lines, w), w.end + 1).join('\n') : ''
}

export function failingStepText(log) {
  const lines = cleanLog(log)
  const w = firstStepWindow(lines)
  return w ? lines.slice(w.start, w.end + 1).join('\n') : ''
}

const MIN_SIGNATURE = 20

function flakeSignatures(issueText) {
  const text = String(issueText ?? '')
  const out = new Set()
  const add = (s) => {
    const t = s.replace(/\s+/g, ' ').trim()
    if (t.length >= MIN_SIGNATURE) out.add(t)
  }
  for (const m of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) for (const l of m[1].split('\n')) add(l)
  for (const m of text.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`\n]+)`/g)) add(m[1])
  return [...out]
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function signaturePattern(sig) {
  const src = sig
    .split(/…|\.\.\./)
    .map((piece) =>
      piece
        .split(/([A-Za-z0-9]+)/)
        .map((tok, i) => {
          if (i % 2 === 0) return escape(tok).replace(/\s+/g, '\\s+')
          if (/\d/.test(tok) && /[A-Za-z]/.test(tok) && tok.length >= 5) return '[A-Za-z0-9]+'
          if (/^\d+$/.test(tok)) return '\\d+'
          return tok
        })
        .join(''),
    )
    .join('.*?')
  return new RegExp(src, 'i')
}

export const testName = (line) =>
  String(line ?? '')
    .replace(/^\s*(?:FAIL|×|✗|✘|❌)\s+/, '')
    .replace(/^\S+\s{2,}(?=\S+\.(?:test|spec)\.)/, '')
    .replace(/^test\s+(\S+)\s+\.\.\.\s+FAILED.*$/, '$1')
    .replace(/\s+/g, ' ')
    .trim()

export function matchKnownFailure(failure, issueText) {
  if (!failure || (!failure.line && !failure.error)) return null
  const candidates = [failure.line, failure.error].filter(Boolean)
  for (const sig of flakeSignatures(issueText)) {
    const re = signaturePattern(sig)
    if (candidates.some((c) => re.test(c))) return clip(sig, 160)
  }
  const name = testName(failure.line)
  const flat = String(issueText ?? '').replace(/\s+/g, ' ')
  if (name.length >= MIN_SIGNATURE && flat.toLowerCase().includes(name.toLowerCase())) return clip(name, 160)
  return null
}
