import { layoutClass, LAYOUT_COLORS, STANDS_STILL } from './names.js'
import { oneOf } from './faults.js'
import { anyOrder, first, LONGEST_LENGTH, measured, numberIn, separated, shift, size, upTo, words, type Read } from './style-value.js'

const LONGEST_TIME = 60_000
const SHORTEST_ANIMATION = 350
const MOST_MOTIONS = 4
const LARGEST_FONT = 100
const DEEPEST_COLOR = 4

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const VAR = new Set(['var'])
const COLOR_MIX = new Set(['color-mix'])
const mixIn = words('oklab', 'srgb')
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
const easing = words('ease', 'linear', 'ease-in', 'ease-out', 'ease-in-out')

const TRANSFORMS: ReadonlyMap<string, { read: Read; most: number }> = new Map([
  ['translate', { read: shift, most: 2 }],
  ['translateX', { read: shift, most: 1 }],
  ['translateY', { read: shift, most: 1 }],
  ['scale', { read: numberIn(0, 10), most: 2 }],
])
const TRANSFORM_NAMES = new Set(TRANSFORMS.keys())
const transformStep: Read = (value) => {
  const name = value.call(TRANSFORM_NAMES)
  const def = name && TRANSFORMS.get(name)
  if (!def) return null
  const inside = separated(def.most, def.read)(value)
  return inside && value.sign(')') ? `${name}(${inside})` : null
}

const animationName: Read = (value) => {
  if (value.next?.kind !== 'word') return null
  const name = value.take()?.text ?? ''
  value.animations.push({ name, lasts: 0 })
  return `var(${STANDS_STILL}, ${layoutClass(name)})`
}
const animation = anyOrder(
  {
    duration: time(SHORTEST_ANIMATION, LONGEST_TIME),
    delay: time(0, LONGEST_TIME),
    easing,
    count: first(words('infinite'), numberIn(0, 1000)),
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
  ['flex', { read: first(none, upTo(3, first(numberIn(0, 1000), size, words('auto')))), takes: 'none, or up to three of: a number, a length, auto' }],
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
  ['opacity', { read: numberIn(0, 1), takes: 'a number from 0 to 1' }],
  ['color', { read: color, takes: A_COLOR }],
  ['font-size', { read: measured(0, ['px'], LARGEST_FONT), takes: `a length in px, up to ${LARGEST_FONT}` }],
  ['font-weight', { read: first(words('normal', 'bold'), numberIn(100, 900)), takes: 'a number from 100 to 900, normal or bold' }],
  ['line-height', { read: first(numberIn(0, 10), measured(0, ['px'])), takes: 'a number up to 10 or a length in px' }],
  ['letter-spacing', { read: first(words('normal'), measured(-LONGEST_LENGTH, ['px', 'em'])), takes: 'a length in px or em, or normal' }],
  ['text-align', keywords('left', 'center', 'right', 'start', 'end')],
  ['white-space', keywords('normal', 'nowrap')],
  ['transform', { read: alone(none, upTo(8, transformStep)), takes: `none, or ${oneOf(TRANSFORM_NAMES)}` }],
  [
    'transition',
    {
      read: alone(
        none,
        separated(MOST_MOTIONS, anyOrder({ property: words('transform', 'opacity', 'color', 'background-color'), duration: time(0, LONGEST_TIME), easing, delay: time(0, LONGEST_TIME) }, ['property', 'duration'])),
      ),
      takes: 'none, or for each of transform, opacity, color and background-color a time such as 150ms and an easing',
    },
  ],
  [
    'animation',
    {
      read: alone(none, separated(MOST_MOTIONS, timedAnimation)),
      takes: `none, or up to ${MOST_MOTIONS} of: the name of a @keyframes with a time of at least ${SHORTEST_ANIMATION}ms, an easing and how often`,
    },
  ],
])

export const KEYFRAME_PROPERTIES: ReadonlySet<string> = new Set(['transform', 'opacity'])
