import { oneOf, shortQuote, type Faults } from './faults.js'
import { LAYOUT_LIMITS } from './limits.js'
import { LAYOUT_ROOT, layoutClass } from './names.js'
import { isClassName, readSelector } from './selector.js'
import { isSign, styleTokens, written, type StyleToken } from './style-tokens.js'
import { StyleValue } from './style-value.js'
import { KEYFRAME_PROPERTIES, STYLE_PROPERTIES } from './style-values.js'

const SHORTEST_STEP = 175
export function readStyle(css: string, lineOf: (index: number) => number, faults: Faults): string {
  return new StyleReader(styleTokens(css, lineOf, faults), faults).read()
}

class StyleReader {
  private at = 0
  private selectors = 0
  private readonly closestSteps = new Map<string, number>()
  private readonly played: { name: string; lasts: number; line: number }[] = []

  constructor(
    private readonly tokens: readonly StyleToken[],
    private readonly faults: Faults,
  ) {}

  read(): string {
    const css = this.rules(() => this.at >= this.tokens.length, true)
    for (const { name, lasts, line } of this.played) {
      const share = this.closestSteps.get(name)
      if (share === undefined) this.faults.add(line, `animation: there is no @keyframes ${shortQuote(name)}.`)
      else if (lasts * share < SHORTEST_STEP) this.faults.add(line, `animation: two steps of @keyframes ${shortQuote(name)} come ${Math.round(lasts * share)}ms after each other. ${SHORTEST_STEP}ms is the least, so nothing flickers.`)
    }
    return css.join('\n')
  }

  private get line(): number {
    return (this.tokens[this.at] ?? this.tokens.at(-1))?.line ?? 1
  }

  private rules(ended: () => boolean, outermost: boolean): string[] {
    const css: string[] = []
    while (!ended()) {
      const line = this.line
      const head = this.upToSign('{')
      const start = head[0]
      if (start?.kind === 'word' && start.text.startsWith('@')) css.push(...this.atRule(head, line, outermost))
      else css.push(...this.rule(head, line))
    }
    return css
  }

  private atRule(head: StyleToken[], line: number, outermost: boolean): string[] {
    const [start, ...rest] = head
    if (outermost && start?.text === '@keyframes') return this.keyframesRule(rest, line)
    if (outermost && start?.text === '@container') return this.containerRule(rest, line)
    this.faults.add(line, `${shortQuote(start?.text ?? '')} is not in this format here. @keyframes and @container (max-width: 210px) are, outside every other rule.`)
    this.skipBlock()
    return []
  }

  private containerRule(condition: StyleToken[], line: number): string[] {
    const [open, name, colon, width, close] = condition
    const amount = Number(width?.text)
    const fits =
      condition.length === 5 && isSign(open, '(') && name?.text === 'max-width' && isSign(colon, ':') && width?.unit === 'px' && amount > 0 && amount <= 1000 && isSign(close, ')')
    if (!fits) this.faults.add(line, '@container takes one condition: (max-width: 210px).')
    const inside = this.rules(() => this.closesBlock(), false)
    return fits ? [`@container ${LAYOUT_ROOT} (max-width: ${amount}px) {`, ...inside, '}'] : []
  }

  private closesBlock(): boolean {
    if (this.at >= this.tokens.length) return this.unclosed()
    if (!isSign(this.tokens[this.at], '}')) return false
    this.at++
    return true
  }

  private keyframesRule(head: StyleToken[], line: number): string[] {
    const name = head[0]?.text ?? ''
    if (head.length !== 1 || !isClassName(name)) this.faults.add(line, '@keyframes takes one name.')
    const steps: string[] = []
    const percents = new Set([0, 100])
    while (!this.closesBlock()) {
      const at = this.line
      const points = this.commaParts(this.upToSign('{')).map((part) => this.keyframePoint(part, at))
      for (const point of points) percents.add(point)
      steps.push(`${points.map((point) => `${point}%`).join(', ')} { ${this.declarations(KEYFRAME_PROPERTIES)} }`)
    }
    const inOrder = [...percents].sort((a, b) => a - b)
    this.closestSteps.set(name, Math.min(...inOrder.slice(1).map((point, i) => point - (inOrder[i] ?? 0))) / 100)
    return [`@keyframes ${layoutClass(name)} { ${steps.join(' ')} }`]
  }

  private keyframePoint(part: StyleToken[], line: number): number {
    const [point] = part
    const percent = point?.kind === 'number' && point.unit === '%' ? Number(point.text) : null
    if (part.length === 1 && point?.text === 'from') return 0
    if (part.length === 1 && point?.text === 'to') return 100
    if (part.length === 1 && percent !== null && percent >= 0 && percent <= 100) return percent
    this.faults.add(line, `${shortQuote(written(part))} is not a step of a @keyframes: from, to or a percentage.`)
    return 0
  }

  private rule(head: StyleToken[], line: number): string[] {
    const parts = this.commaParts(head)
    this.selectors += parts.length
    if (this.selectors > LAYOUT_LIMITS.selectors) this.faults.overLimit(line, `The style has more than ${LAYOUT_LIMITS.selectors} selectors.`)
    const selectors = parts.flatMap((part) => readSelector(part, line, this.faults) ?? [])
    const body = this.declarations(null)
    return selectors.length > 0 && body ? [`${selectors.join(', ')} { ${body} }`] : []
  }

  private declarations(only: ReadonlySet<string> | null): string {
    const css: string[] = []
    while (!this.closesBlock()) {
      if (isSign(this.tokens[this.at], ';')) {
        this.at++
        continue
      }
      const line = this.line
      const start = this.at
      while (this.at < this.tokens.length && !isSign(this.tokens[this.at], ';') && !isSign(this.tokens[this.at], '}')) {
        if (isSign(this.tokens[this.at], '{')) this.faults.overLimit(this.line, 'A rule stands inside another rule, or a } is missing before it.')
        this.at++
      }
      const one = this.declaration(this.tokens.slice(start, this.at), only, line)
      if (one) css.push(one)
    }
    return css.join('; ')
  }

  private declaration(tokens: StyleToken[], only: ReadonlySet<string> | null, line: number): string | null {
    const [name, colon, ...rest] = tokens
    if (name?.kind !== 'word' || !isSign(colon, ':')) return this.faults.refuse(line, `${shortQuote(written(tokens))} is not written as property: value.`)
    const property = STYLE_PROPERTIES.get(name.text)
    if (!property) return this.faults.refuse(line, `${shortQuote(name.text)} is no property of this format. Properties: ${oneOf(STYLE_PROPERTIES.keys())}.`)
    if (only && !only.has(name.text)) return this.faults.refuse(line, `@keyframes may change ${oneOf(only)}, not ${name.text}.`)
    const value = new StyleValue(rest)
    const read = property.read(value)
    if (read === null || !value.done) return this.faults.refuse(line, `${name.text} cannot be ${shortQuote(written(rest))}. It takes ${property.takes}.`)
    this.played.push(...value.animations.map((animation) => ({ ...animation, line })))
    return `${name.text}: ${read}`
  }

  private commaParts(tokens: readonly StyleToken[]): StyleToken[][] {
    const parts: StyleToken[][] = [[]]
    for (const token of tokens) {
      if (isSign(token, ',')) parts.push([])
      else parts.at(-1)?.push(token)
    }
    return parts
  }

  private upToSign(sign: string): StyleToken[] {
    const start = this.at
    while (!isSign(this.tokens[this.at], sign)) {
      if (this.at >= this.tokens.length || isSign(this.tokens[this.at], '}') || isSign(this.tokens[this.at], ';'))
        this.faults.overLimit(this.line, `${shortQuote(written(this.tokens.slice(start, this.at + 1)))} stands outside every rule.`)
      this.at++
    }
    return this.tokens.slice(start, this.at++)
  }

  private skipBlock(): void {
    let open = 1
    while (open > 0) {
      const token = this.tokens[this.at++]
      if (!token) this.unclosed()
      if (isSign(token, '{')) open++
      if (isSign(token, '}')) open--
    }
  }

  private unclosed(): never {
    return this.faults.overLimit(this.tokens.at(-1)?.line ?? 1, 'A { is not closed with } before the style ends.')
  }
}
