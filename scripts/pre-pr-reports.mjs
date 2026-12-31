import { relative } from 'node:path'
import { canonical } from './pre-pr-worktrees.mjs'

const relFile = (root, name) => relative(canonical(root), name).split('\\').join('/')

const testKey = (file, name) => `${file}\0${name}`

export const tail = (text, lines = 25) => String(text ?? '').trim().split('\n').slice(-lines).join('\n')

export function orphansOf(cruise) {
  return [...new Set((cruise?.summary?.violations ?? []).filter((v) => v?.rule?.name === 'no-orphans').map((v) => v.from))].sort()
}

export function depErrorsOf(cruise) {
  const lines = (cruise?.summary?.violations ?? [])
    .filter((v) => v?.rule?.severity === 'error' && v.rule.name !== 'no-orphans')
    .map((v) => {
      const path = v.cycle?.length ? [v.from, ...v.cycle.map((c) => c.name ?? c)].join(' -> ') : `${v.from}${v.to ? ` -> ${v.to}` : ''}`
      return `${path} breaks ${v.rule.name} (tooling/dependency-cruiser.cjs)`
    })
  return [...new Set(lines)].sort()
}

export function importersOf(modules, files) {
  const dependents = new Map()
  for (const m of modules) dependents.set(m.source, [...(dependents.get(m.source) ?? []), ...(m.dependents ?? [])])
  const reached = new Set(files)
  for (const file of reached) for (const importer of dependents.get(file) ?? []) reached.add(importer)
  return [...reached].slice(new Set(files).size).sort()
}

export function vitestTests(report, root) {
  return (report?.testResults ?? []).flatMap((f) =>
    (f.assertionResults ?? []).map((t) => ({
      file: relFile(root, f.name),
      name: [...(t.ancestorTitles ?? []), t.title].join(' > '),
      status: t.status,
    })),
  )
}

export const noReport = (timedOut, limitMs, out = '') =>
  timedOut
    ? `vitest was stopped after ${Math.round(limitMs / 1000)} s, the most it was given, before it had finished`
    : `vitest gave no report (it did not start, or crashed)${stripAnsi(out).trim() ? `; ${lastWords(stripAnsi(out))}` : ''}`

function lastWords(text) {
  const last = tail(text, 12)
  const cause = text.split('\n').map((l) => l.trim()).find((l) => /\b\w*Error\b:/.test(l))
  return cause && !last.includes(cause) ? `its error: ${cause}\nits last lines:\n${last}` : `its last lines:\n${last}`
}

export function filesRunMs(report, root, files) {
  return Math.max(0, ...(report?.testResults ?? []).filter((f) => files.includes(relFile(root, f.name))).map((f) => f.endTime - f.startTime || 0))
}

export function passingNewTests({ reverted, base }) {
  const before = new Set(base.map((t) => testKey(t.file, t.name)))
  return reverted.filter((t) => t.status === 'passed' && !before.has(testKey(t.file, t.name)))
}

const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')
const stripAnsi = (t) => String(t ?? '').replace(ANSI_COLOUR, '')

const DETAIL_LINES = 20

export function failuresOf(report, root) {
  const of = (m) => {
    const lines = stripAnsi(m).split('\n').map((l) => l.trimEnd())
    const end = lines.findIndex((l) => /^\s+at /.test(l))
    const detail = (end < 0 ? lines : lines.slice(0, end)).filter((l) => l.trim()).slice(0, DETAIL_LINES)
    return { line: detail[0]?.trim() ?? 'failed', detail }
  }
  return (report?.testResults ?? []).flatMap((f) => {
    const file = relFile(root, f.name)
    const tests = (f.assertionResults ?? []).filter((t) => t.status === 'failed')
    if (tests.length) return tests.map((t) => ({ file, name: [...(t.ancestorTitles ?? []), t.title].join(' > '), ...of(t.failureMessages?.[0]) }))
    return f.status === 'failed' ? [{ file, name: '', ...of(f.message) }] : []
  })
}

export const isGuardTest = (g, name) => new RegExp(g.tests).test(name.replaceAll(' > ', ' '))

export const failureLabel = (f) => `${f.file}${f.name ? ` > ${f.name}` : ''}`
