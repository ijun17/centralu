import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { SLOW } from '../../../tooling/test-timing.js'
import { asciiOnly, bundleHostScript, hostScript } from './bundle-host.mjs'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const NOT_ASCII = /[\u0080-\uffff]/g

function placesAnEscapeChanges(script: string): string[] {
  const places = [...script.matchAll(NOT_ASCII)].map((m) => m.index)
  const changed = new Set<string>()
  const file = ts.createSourceFile('main.mjs', script, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const visit = (node: ts.Node): void => {
    if (!places.some((i) => i >= node.pos && i < node.end)) return
    let leaf = true
    ts.forEachChild(node, (child) => {
      leaf = false
      visit(child)
    })
    if (!leaf) return
    const start = node.getStart(file)
    for (const i of places.filter((at) => at >= start && at < node.end)) {
      const slashes = /\\*$/.exec(script.slice(start, i))![0].length
      if (!ts.isRegularExpressionLiteral(node) || slashes % 2 === 1) changed.add(script.slice(start, node.end))
    }
  }
  visit(file)
  return [...changed]
}

it('ships the host as ASCII, so that V8 keeps its source in one byte per character', { timeout: 60_000 * SLOW }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-bundle-host-'))
  try {
    await bundleHostScript({ root: ROOT, outfile: join(dir, 'main.mjs'), buildId: 'test' })
    expect(readFileSync(join(dir, 'main.mjs'), 'utf8').match(NOT_ASCII)).toBeNull()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  expect(placesAnEscapeChanges(await hostScript({ root: ROOT, buildId: 'test' }))).toEqual([])
})

it.each([
  ['/^[…”]+$/.test("\\u2026")', []],
  ['/^[¹²³]$/i.test("\\u00b2")', []],
  ['/^.😀$/.test("a\\ud83d\\ude00")', []],
  ['/^😀{2}$/u.test("\\ud83d\\ude00\\ud83d\\ude00")', []],
  ['/^[😀-😂]$/v.test("\\ud83d\\ude01")', []],
  ['/(?<이>a)/.exec("a").groups["\\uc774"] === "a"', []],
  ['/*! © */ true', []],
  ['String.raw`—` === "\\u2014"', ['`—`']],
  ['String.raw`a${1}—` === "a1\\u2014"', ['}—`']],
  ['/\\—/.test("\\u2014")', ['/\\—/']],
])('knows whether an escape keeps the meaning of %s', (source, changed) => {
  expect(runInNewContext(source)).toBe(true)
  expect(runInNewContext(asciiOnly(source))).toBe(changed.length === 0)
  expect(placesAnEscapeChanges(source)).toEqual(changed)
})
