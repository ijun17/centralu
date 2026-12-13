import { isIP } from 'node:net'

export function isThisMachineHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (h === 'localhost' || h.endsWith('.localhost')) return true
  if (isIP(h) === 4) return isThisMachineV4(h.split('.').map(Number) as [number, number, number, number])
  if (isIP(h) !== 6) return false
  if (h === '::1' || h === '::' || /^fe[89ab]/.test(h) || h.startsWith('::ffff:')) return true
  const groups = v6Groups(h)
  if (!groups) return false
  const tail = groups.slice(6)
  const head = groups.slice(0, 6)
  const compatible = head.every((g) => g === 0)
  const nat64 = head[0] === 0x64 && head[1] === 0xff9b && head.slice(2).every((g) => g === 0)
  if (!compatible && !nat64) return false
  const [hi, lo] = tail as [number, number]
  return isThisMachineV4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff])
}

function isThisMachineV4([a, b]: readonly number[]): boolean {
  return a === 127 || a === 0 || (a === 169 && b === 254)
}

function v6Groups(h: string): number[] | null {
  let text = h
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number]
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const side = (part: string | undefined) => (part ? part.split(':').map((g) => parseInt(g, 16)) : [])
  const left = side(halves[0])
  const right = side(halves[1])
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0
  const groups = halves.length === 2 ? [...left, ...new Array<number>(Math.max(fill, 0)).fill(0), ...right] : left
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null
}
