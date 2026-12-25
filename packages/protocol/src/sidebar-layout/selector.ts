import { oneOf, shortQuote, type Faults } from './faults.js'
import { LAYOUT_LIMITS } from './limits.js'
import { LAYOUT_ELEMENTS, LAYOUT_FACTS, LAYOUT_ROOT, layoutClass, layoutFact, layoutTag } from './names.js'
import { isSign, written, type StyleToken } from './style-tokens.js'

const CARRIES_FACTS: ReadonlySet<string> = new Set(['project', 'session', 'miniapp', 'row'])
const ONE_RULE = 'A selector is an element, a .class or both, with [fact] and :hover, and at most one more of these before it.'
const CLASS_NAME = /^[a-zA-Z][\w-]{0,39}$/
export const isClassName = (name: string): boolean => CLASS_NAME.test(name)

export function readSelector(tokens: StyleToken[], line: number, faults: Faults): string | null {
  if (tokens.length > LAYOUT_LIMITS.selectorTokens) return faults.refuse(line, `${shortQuote(written(tokens))}: ${ONE_RULE}`)
  const steps: StyleToken[][] = []
  for (const token of tokens) {
    const step = steps.at(-1)
    if (step && !(token.spaced && !insideFact(step))) step.push(token)
    else steps.push([token])
  }
  const done = steps.map((step) => selectorStep(step, line, faults))
  if (steps.length === 0 || steps.length > 2) faults.add(line, `${shortQuote(written(tokens))}: ${ONE_RULE}`)
  return done.every((step) => step !== null) ? `:where(.${LAYOUT_ROOT}) ${done.join(' ')}` : null
}

const insideFact = (step: readonly StyleToken[]): boolean =>
  step.findLastIndex((t) => isSign(t, '[')) > step.findLastIndex((t) => isSign(t, ']'))

function selectorStep(step: StyleToken[], line: number, faults: Faults): string | null {
  let css = ''
  let at = 0
  const element = step[0]?.kind === 'word' ? step[0] : null
  if (element) {
    const known = LAYOUT_ELEMENTS.get(element.text)
    if (!known) return faults.refuse(line, `${shortQuote(element.text)} is no element. Elements: ${oneOf(LAYOUT_ELEMENTS.keys())}.`)
    css = layoutTag(known.name)
    at = 1
  }
  while (at < step.length) {
    const name = step[at + 1]
    if (isSign(step[at], '.') && name?.kind === 'word' && isClassName(name.text)) {
      css += `.${layoutClass(name.text)}`
      at += 2
    } else if (isSign(step[at], ':') && name?.text === 'hover') {
      css += ':hover'
      at += 2
    } else if (isSign(step[at], '[')) {
      const end = step.findIndex((t, i) => i > at && isSign(t, ']'))
      const carried = end < 0 ? null : fact(step.slice(at + 1, end), element?.text ?? null, line, faults)
      if (carried === null) return end < 0 ? faults.refuse(line, 'A [ is not closed with ].') : null
      css += carried
      at = end + 1
    } else return faults.refuse(line, `${shortQuote(written(step))}: ${ONE_RULE}`)
  }
  return css.replaceAll(':hover', '') ? css : faults.refuse(line, `:hover needs the element, .class or [fact] it is for.`)
}

function fact(inside: StyleToken[], element: string | null, line: number, faults: Faults): string | null {
  const [name, equals, value] = inside
  const def = name && LAYOUT_FACTS.get(name.text)
  if (!def) return faults.refuse(line, `${shortQuote(`[${written(inside)}]`)} is no fact. Facts: ${oneOf(LAYOUT_FACTS.keys())}.`)
  if (element !== null && !(CARRIES_FACTS.has(element) && (element === 'row' || def.of.some((thing) => thing === element))))
    return faults.refuse(line, `<${element}> never carries [${name.text}]. ${oneOf(def.of.map((thing) => `<${thing}>`))} and its <row> do.`)
  if (def.values === null) return inside.length === 1 ? `[${layoutFact(name.text)}]` : faults.refuse(line, `[${name.text}] takes no value: it is there or it is not.`)
  const fits = inside.length === 3 && isSign(equals, '=') && value?.unit === '' && def.values.includes(value.text)
  return fits ? `[${layoutFact(name.text)}="${value.text}"]` : faults.refuse(line, `[${name.text}="…"] takes one of: ${oneOf(def.values)}.`)
}
