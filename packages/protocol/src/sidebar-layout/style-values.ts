import { layoutClass, LAYOUT_COLORS } from './names.js'
import { oneOf } from './faults.js'
import { isSign, type StyleToken } from './style-tokens.js'

const LONGEST_LENGTH = 1000
const LONGEST_TIME = 60_000
const SHORTEST_ANIMATION = 350
const MOST_MOTIONS = 4
const LARGEST_FONT = 100
const DEEPEST_COLOR = 4

export class StyleValue {
  private at = 0
  readonly animations: { name: string; lasts: number }[] = []

  constructor(private readonly tokens: readonly StyleToken[]) {}

  get done(): boolean {
    return this.at >= this.tokens.length
  }

  get next(): StyleToken | undefined {
    return this.tokens[this.at]
  }

  take(): StyleToken | undefined {
    return this.tokens[this.at++]
  }

  word(allowed: ReadonlySet<string>): string | null {
    const token = this.next
    if (token?.kind !== 'word' || !allowed.has(token.text) || this.opensCall()) return null
    this.at++
    return token.text
  }

  sign(sign: string): boolean {
    if (!isSign(this.next, sign)) return false
    this.at++
    return true
  }

  call(allowed: ReadonlySet<string>): string | null {
    const token = this.next
    if (token?.kind !== 'word' || !allowed.has(token.text) || !this.opensCall()) return null
    this.at += 2
    return token.text
  }

  number(min: number, max: number, units: ReadonlySet<string>): { amount: number; unit: string } | null {
    const token = this.next
    if (token?.kind !== 'number' || !units.has(token.unit)) return null
    const amount = Number(token.text)
    if (amount < min || amount > max) return null
    this.at++
    return { amount, unit: token.unit }
  }

  attempt<T>(read: (value: StyleValue) => T | null): T | null {
    const start = this.at
    const found = read(this)
    if (found === null) this.at = start
    return found
  }

  private opensCall(): boolean {
    const after = this.tokens[this.at + 1]
    return isSign(after, '(') && after?.spaced === false
  }
}

type Read = (value: StyleValue) => string | null

const words = (...allowed: string[]): Read => {
  const set = new Set(allowed)
  return (value) => value.word(set)
}

const plain = (min: number, max: number): Read => (value) => {
  const found = value.number(min, max, new Set(['']))
  return found && String(found.amount)
}

const measured = (min: number, units: readonly string[], max = LONGEST_LENGTH): Read => (value) => {
  const found = value.number(min, max, new Set([...units, '']))
  if (!found || (found.unit === '' && found.amount !== 0)) return null
  return `${found.amount}${found.unit}`
}
const LENGTH_UNITS = ['px', 'em', '%']
const size = measured(0, LENGTH_UNITS)
const shift = measured(-LONGEST_LENGTH, LENGTH_UNITS)

const first = (...reads: Read[]): Read => (value) => {
  for (const read of reads) {
    const found = value.attempt(read)
    if (found !== null) return found
  }
  return null
}

const upTo = (most: number, read: Read): Read => (value) => {
  const found: string[] = []
  while (!value.done && found.length < most) {
    const one = read(value)
    if (one === null) return null
    found.push(one)
  }
  return found.length > 0 ? found.join(' ') : null
}

const list = (most: number, read: Read): Read => (value) => {
  const found: string[] = []
  do {
    const one = read(value)
    if (one === null) return null
    found.push(one)
  } while (found.length < most && value.sign(','))
  return found.join(', ')
}

const anyOrder = (reads: Record<string, Read>, needed: readonly string[]): Read => (value) => {
  const found = new Map<string, string>()
  while (!value.done && !isSign(value.next, ',')) {
    const hit = Object.entries(reads).find(([part, read]) => {
      if (found.has(part)) return false
      const one = value.attempt(read)
      if (one !== null) found.set(part, one)
      return one !== null
    })
    if (!hit) return null
  }
  return needed.every((part) => found.has(part)) ? Object.keys(reads).flatMap((part) => found.get(part) ?? []).join(' ') : null
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const VAR = new Set(['var'])
const COLOR_MIX = new Set(['color-mix'])
const mixIn = words('oklab', 'oklch', 'srgb')
const inWord = words('in')
const plainColor = words('transparent', 'currentcolor', 'currentColor')
const share: Read = (value) => {
  const found = value.number(0, 100, new Set(['%']))
  return found && `${found.amount}%`
}

const colorAt = (deep: number): Read => (value) => {
  const token = value.next
  if (token?.kind === 'hash') return HEX.test(token.text) ? (value.take(), token.text) : null
  if (value.call(VAR)) {
    const name = value.take()
    const known = name?.kind === 'word' && name.text.startsWith('--') && LAYOUT_COLORS.has(name.text.slice(2))
    return known && value.sign(')') ? `var(--color-${name.text.slice(2)})` : null
  }
  if (value.call(COLOR_MIX)) {
    if (deep >= DEEPEST_COLOR || !inWord(value)) return null
    const space = mixIn(value)
    const parts = [1, 2].map(() => {
      if (!value.sign(',')) return null
      const color = colorAt(deep + 1)(value)
      const part = share(value)
      return color && (part ? `${color} ${part}` : color)
    })
    return space && parts.every((p) => p !== null) && value.sign(')') ? `color-mix(in ${space}, ${parts.join(', ')})` : null
  }
  return plainColor(value)
}
const color = colorAt(0)

const time = (min: number, max: number): Read => (value) => {
  const token = value.next
  const scale = token?.unit === 's' ? 1000 : 1
  const found = value.number(min / scale, max / scale, new Set(['ms', 's']))
  return found && `${found.amount * scale}ms`
}
const BEZIER = new Set(['cubic-bezier'])
const easing: Read = (value) => {
  if (!value.call(BEZIER)) return words('ease', 'linear', 'ease-in', 'ease-out', 'ease-in-out')(value)
  const points = list(4, plain(-5, 5))(value)
  return points?.split(', ').length === 4 && value.sign(')') ? `cubic-bezier(${points})` : null
}

const angle: Read = (value) => {
  const found = value.number(-LONGEST_LENGTH, LONGEST_LENGTH, new Set(['deg']))
  return found && `${found.amount}deg`
}
const TRANSFORMS: ReadonlyMap<string, { read: Read; most: number }> = new Map([
  ['translate', { read: shift, most: 2 }],
  ['translateX', { read: shift, most: 1 }],
  ['translateY', { read: shift, most: 1 }],
  ['scale', { read: plain(0, 10), most: 2 }],
  ['scaleX', { read: plain(0, 10), most: 1 }],
  ['scaleY', { read: plain(0, 10), most: 1 }],
  ['rotate', { read: angle, most: 1 }],
])
const TRANSFORM_NAMES = new Set(TRANSFORMS.keys())
const transformStep: Read = (value) => {
  const name = value.call(TRANSFORM_NAMES)
  const def = name && TRANSFORMS.get(name)
  if (!def) return null
  const inside = list(def.most, def.read)(value)
  return inside && value.sign(')') ? `${name}(${inside})` : null
}

const animationName: Read = (value) => {
  if (value.next?.kind !== 'word') return null
  const name = value.take()?.text ?? ''
  value.animations.push({ name, lasts: 0 })
  return layoutClass(name)
}
const animation = anyOrder(
  {
    duration: time(SHORTEST_ANIMATION, LONGEST_TIME),
    delay: time(0, LONGEST_TIME),
    easing,
    count: first(words('infinite'), plain(0, 1000)),
    direction: words('normal', 'reverse', 'alternate', 'alternate-reverse'),
    fill: words('none', 'forwards', 'backwards', 'both'),
    name: animationName,
  },
  ['name', 'duration'],
)
const timedAnimation: Read = (value) => {
  const read = animation(value)
  const played = value.animations.at(-1)
  if (read && played) played.lasts = Number.parseFloat(read)
  return read
}

const none = words('none')
const alone = (word: Read, otherwise: Read): Read => (value) => word(value) ?? otherwise(value)
const side = upTo(4, size)
const line = anyOrder({ width: measured(0, ['px']), style: words('solid', 'dashed', 'dotted', 'none'), color }, ['style'])
const POSITIONS = ['center', 'start', 'end', 'flex-start', 'flex-end', 'stretch'] as const
const keywords = (...allowed: string[]): StylePropertyDef => ({ read: words(...allowed), takes: oneOf(allowed) })

export type StylePropertyDef = { read: Read; takes: string }

const A_LENGTH = 'a length in px, em or %, up to 1000'
const A_COLOR = 'var(--ink) or another theme color, a hex color, color-mix(in oklab, …), transparent or currentcolor'
const extent = (word: string): StylePropertyDef => ({ read: alone(words(word), size), takes: `${A_LENGTH}, or ${word}` })
const eachSide = (name: string, def: StylePropertyDef, whole: StylePropertyDef): [string, StylePropertyDef][] => [
  [name, whole],
  ...['top', 'right', 'bottom', 'left'].map((s): [string, StylePropertyDef] => [`${name}-${s}`, def]),
]
const marginSide = alone(words('auto'), size)
const aLine: StylePropertyDef = { read: line, takes: 'a width in px, a style (solid, dashed, dotted, none) and a color' }

export const STYLE_PROPERTIES: ReadonlyMap<string, StylePropertyDef> = new Map([
  ['display', keywords('block', 'flex', 'contents', 'none')],
  ['flex-direction', keywords('row', 'column')],
  ['flex-wrap', keywords('wrap', 'nowrap')],
  ['flex', { read: first(none, upTo(3, first(plain(0, 1000), size, words('auto')))), takes: 'none, or up to three of: a number, a length, auto' }],
  ['align-items', keywords(...POSITIONS, 'baseline')],
  ['justify-content', keywords(...POSITIONS, 'space-between', 'space-around', 'space-evenly')],
  ['gap', { read: upTo(2, size), takes: `one or two of: ${A_LENGTH}` }],
  ['width', extent('auto')],
  ['min-width', extent('auto')],
  ['max-width', extent('none')],
  ['height', extent('auto')],
  ['min-height', extent('auto')],
  ['max-height', extent('none')],
  ...eachSide('padding', { read: size, takes: A_LENGTH }, { read: side, takes: `one to four of: ${A_LENGTH}` }),
  ...eachSide('margin', { read: marginSide, takes: `${A_LENGTH}, not negative, or auto` }, { read: upTo(4, marginSide), takes: `one to four of: ${A_LENGTH}, not negative, or auto` }),
  ['background-color', { read: color, takes: A_COLOR }],
  ...eachSide('border', aLine, aLine),
  ['border-radius', { read: side, takes: `one to four of: ${A_LENGTH}` }],
  ['opacity', { read: plain(0, 1), takes: 'a number from 0 to 1' }],
  ['color', { read: color, takes: A_COLOR }],
  ['font-size', { read: measured(0, ['px'], LARGEST_FONT), takes: `a length in px, up to ${LARGEST_FONT}` }],
  ['font-weight', { read: first(words('normal', 'bold'), plain(100, 900)), takes: 'a number from 100 to 900, normal or bold' }],
  ['line-height', { read: first(plain(0, 10), measured(0, ['px'])), takes: 'a number up to 10 or a length in px' }],
  ['letter-spacing', { read: first(words('normal'), measured(-LONGEST_LENGTH, ['px', 'em'])), takes: 'a length in px or em, or normal' }],
  ['text-align', keywords('left', 'center', 'right', 'start', 'end')],
  ['white-space', keywords('normal', 'nowrap')],
  ['transform', { read: alone(none, upTo(8, transformStep)), takes: `none, or ${oneOf(TRANSFORM_NAMES)}` }],
  [
    'transition',
    {
      read: alone(
        none,
        list(MOST_MOTIONS, anyOrder({ property: words('transform', 'opacity', 'color', 'background-color'), duration: time(0, LONGEST_TIME), easing, delay: time(0, LONGEST_TIME) }, ['property', 'duration'])),
      ),
      takes: 'none, or for each of transform, opacity, color and background-color a time such as 150ms and an easing',
    },
  ],
  [
    'animation',
    {
      read: alone(none, list(MOST_MOTIONS, timedAnimation)),
      takes: `none, or up to ${MOST_MOTIONS} of: the name of a @keyframes with a time of at least ${SHORTEST_ANIMATION}ms, an easing and how often`,
    },
  ],
])

export const KEYFRAME_PROPERTIES: ReadonlySet<string> = new Set(['transform', 'opacity'])
