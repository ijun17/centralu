import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { renderMethodRightsDoc } from './method-rights-doc.js'
import { limitedRight } from '../transport/method-rights.js'
import { METHOD_RIGHTS } from '../rpc.js'
import { WINDOW_METHODS } from '../sessions/window-rpc.js'

const repo = (p: string) => fileURLToPath(new URL(`../../../../${p}`, import.meta.url))

describe('what the limited credential may call, written down (#1405)', () => {
  it('docs/generated/method-rights.md is what the table says (run `pnpm docs:rights` after changing a class)', () => {
    expect(readFileSync(repo('docs/generated/method-rights.md'), 'utf8')).toBe(renderMethodRightsDoc())
  })
})

type WindowCall = { method: string; at: string; carded: boolean }

const raisesAlways = (l: string) => l.includes('askHost(') && !l.includes('action')

function changeCardRaisesAlways(): boolean {
  const lines = readFileSync(repo('packages/agent-host/src/sessions/change-card.ts'), 'utf8').split('\n')
  const at = lines.findIndex((l) => l.startsWith('export const askChange ='))
  return at >= 0 && lines.slice(at, at + 2).some(raisesAlways)
}

function windowCalls(): WindowCall[] {
  const dir = repo('packages/agent-host/src')
  const shared = changeCardRaisesAlways()
  const calls: WindowCall[] = []
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/'))
  for (const file of files.filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'))) {
    const lines = readFileSync(`${dir}/${file}`, 'utf8').split('\n')
    if (!lines.some((l) => l.includes('callWindow(') || l.includes('WindowCalls<'))) continue
    const helper = lines.findIndex((l) => /^ {2}private async ask\(/.test(l))
    const helperRaisesAlways = helper >= 0 && lines.slice(helper, helper + 4).some((l) => raisesAlways(l) || (shared && /\baskChange\(/.test(l)))
    let start = 0
    lines.forEach((line, i) => {
      if (/^ {2}(?:private |public |protected )?(?:async )?[A-Za-z_]\w*\(/.test(line)) start = i
      for (const m of line.matchAll(/(?:callWindow\(\s*\w+\s*,\s*|\bcall\(\s*)'([\w.]+)'/g))
        calls.push({ method: m[1]!, at: `${file}:${i + 1}`, carded: helperRaisesAlways && cardedBefore(lines, start, i) })
    })
  }
  return calls
}

const indent = (l: string) => l.length - l.trimStart().length

function cardedBefore(lines: string[], start: number, at: number): boolean {
  for (let k = at; k >= start; k--) {
    if (!lines[k]!.includes('this.ask(')) continue
    const depth = indent(lines[k]!)
    if (lines.slice(k + 1, at + 1).every((l) => l.trim() === '' || indent(l) >= depth)) return true
  }
  return false
}

const NAMED_IN_A_VARIABLE: Record<string, { file: string; params: unknown }> = {
  'updates.setAuto': { file: 'packages/agent-host/src/preferences/preferences-flow.ts', params: { enabled: true } },
  'updates.setAutoApply': { file: 'packages/agent-host/src/preferences/preferences-flow.ts', params: { enabled: true } },
}

describe('the limited credential never runs what the Assistant asks the person for (#1405)', () => {
  const calls = windowCalls()

  it("finds the Assistant's window calls and the cards before them (the scan reads the flows)", () => {
    const carded = new Set(calls.filter((c) => c.carded).map((c) => c.method))
    for (const m of ['trash.purge', 'trash.purgeSubagentSteps', 'trash.purgeRuns', 'projects.setTrusted', 'prefs.set']) expect(carded, m).toContain(m)
    expect(calls.find((c) => c.method === 'trash.list')?.carded).toBe(false)
  })

  it('classifies every call made after a card as asks (or asks for some parameters)', () => {
    const wrong = calls
      .filter((c) => c.carded)
      .filter((c) => {
        const rights = METHOD_RIGHTS.get(c.method)
        return rights === 'everyday' || rights === undefined
      })
    expect(wrong.map((c) => `${c.method} (${c.at})`), 'carded by the Assistant yet everyday for the limited credential').toEqual([])
  })

  it('accounts for every method the Assistant may reach through the window', () => {
    const seen = new Set([...calls.map((c) => c.method), ...Object.keys(NAMED_IN_A_VARIABLE)])
    expect(WINDOW_METHODS.filter((m) => !seen.has(m))).toEqual([])
  })

  it('judges the calls whose method is a variable the scan cannot follow by hand, and they ask', () => {
    for (const [m, where] of Object.entries(NAMED_IN_A_VARIABLE)) {
      expect(readFileSync(repo(where.file), 'utf8'), `${m} is no longer named in ${where.file}`).toContain(`'${m}'`)
      expect(limitedRight(METHOD_RIGHTS, m, where.params), m).toBe('asks')
    }
  })
})
