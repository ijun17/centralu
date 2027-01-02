import { PAGE_FILE_MAX_BYTES, lineCounter, readPage } from '@cc/protocol/client'
import { PAGE_NAMES } from '@cc/protocol/page-names'
import { TAKES, fitsName } from './takes.js'

const QUOTED = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\burl\([^)]*\)|<!--|-->/g
const PIECE = /([^{};]*)([{};]|$)/g
const HOLDS_RULES = /^@(media|supports|container|layer|scope|starting-style)\b/i
const OWN_VARIABLE = /^--[\w-]+\s*:/
const NAME = /\[[^\]]*\]|(?<![\w.#:-])([a-z]+(?:-[a-z]+)+)((?:\[[^\]]*\])*)/g
const ON_ANY_ELEMENT = /^(aria-.+|data-.+|class|id|role|style|title)$/
const SHOWN_MAX = 50

const FACTS = new Map<string, readonly string[]>(Object.values(PAGE_NAMES).flatMap((names) => Object.entries(names)))

const noName = (name: string): string => `${name} is not a name of this Centralu, so it does nothing.`

const styleText = (sheets: Iterable<CSSStyleSheet>): string => [...sheets].flatMap((s) => [...s.cssRules].map((r) => r.cssText)).join('\n')

function selectorReads(selector: string, nested: boolean): boolean {
  const whole = selector.replaceAll('&', ':scope')
  try {
    document.createDocumentFragment().querySelector(nested ? whole.replace(/(^|,)\s*(?=[>+~])/g, '$1:scope ') : whole)
    return true
  } catch {
    return false
  }
}

function inSelector(blank: string, selector: string, nested: boolean): string[] {
  if (!selectorReads(selector, nested)) return [`the selector "${selector}" cannot be read, so the rule does nothing.`]
  return [...blank.matchAll(NAME)].flatMap(([, name, tests = '']) => {
    if (name === undefined) return []
    const facts = FACTS.get(name)
    if (!facts) return [noName(name)]
    return [...tests.matchAll(/\[\s*([\w-]+)/g)].flatMap(([, fact = '']) => (facts.includes(fact) || ON_ANY_ELEMENT.test(fact) ? [] : [`${name} has no ${fact}. It has: ${facts.join(', ') || 'none'}.`]))
  })
}

function inDeclaration(declaration: string, isRead: (name: string) => boolean): string[] {
  const [, name = '', written = ''] = /^([\w-]+)\s*:([\s\S]*)$/.exec(declaration) ?? []
  if (name.startsWith('--') && !TAKES.has(name)) return isRead(name) ? [] : [noName(name)]
  return fitsName(name, written.replace(/!\s*important\s*$/i, '').trim()) ? [] : [`this window cannot use "${declaration}".`]
}

function inStyle(css: string, isRead: (name: string) => boolean): { at: number; says: string }[] {
  const blank = css.replace(QUOTED, (quoted) => ' '.repeat(quoted.length))
  const said: { at: number; says: string }[] = []
  let depth = 0
  let ruleFrom = Infinity
  let skippedFrom = Infinity
  for (const { 1: piece = '', 2: end, index } of blank.matchAll(PIECE)) {
    if (said.length >= SHOWN_MAX) break
    const at = index + piece.search(/\S|$/)
    const text = css.slice(at, index + piece.length).trim()
    const rule = piece.trim()
    const say = (lines: string[]) => depth < skippedFrom && said.push(...lines.map((says) => ({ at, says })))
    if (end === '{') {
      if (rule.startsWith('@') ? !HOLDS_RULES.test(rule) : OWN_VARIABLE.test(rule)) skippedFrom = Math.min(skippedFrom, depth + 1)
      else if (!rule.startsWith('@')) {
        say(inSelector(rule, text, depth >= ruleFrom))
        ruleFrom = Math.min(ruleFrom, depth + 1)
      }
      depth++
      continue
    }
    if (rule.startsWith('@import')) say(['@import is left out.'])
    else if (depth === 0 && (end || rule) && !rule.startsWith('@')) say([`"${text}${end}" stands outside of a rule, so the browser leaves it out, and the rule after it too.`])
    else if (rule && !rule.startsWith('@')) say(inDeclaration(text, isRead))
    if (end !== '}') continue
    depth = Math.max(0, depth - 1)
    if (depth < ruleFrom) ruleFrom = Infinity
    if (depth < skippedFrom) skippedFrom = Infinity
  }
  return said
}

export function unused(file: string): string[] {
  const { styles, leftOut } = readPage(file)
  if (styles.length === 0) return [`There is no <style> in it, or it is larger than ${PAGE_FILE_MAX_BYTES / 1024} KB, so it does nothing.`]
  let ours: string | null = null
  const isRead = (name: string) => [file, (ours ??= styleText(document.styleSheets))].some((css) => css.includes(`var(${name}`))
  const said = [
    ...leftOut.map(({ text, line }) => ({ line, says: `<${text}> is left out. ${text === 'script' ? 'A page holds no code in this Centralu.' : 'This Centralu reads only <style>.'}` })),
    ...styles.flatMap(({ text, line }) => {
      const lineAt = lineCounter(text)
      return inStyle(text, isRead).map(({ at, says }) => ({ line: line + lineAt(at) - 1, says }))
    }),
  ]
  return [...new Set(said.sort((a, b) => a.line - b.line).map(({ line, says }) => `Line ${line}: ${says.length > 400 ? `${says.slice(0, 399)}…` : says}`))].slice(0, SHOWN_MAX)
}
