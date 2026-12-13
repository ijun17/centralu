import { isNewerVersion } from '@cc/protocol'

export function floorOf(range: string): string {
  const m = /^>=\s*(\d+)\.(\d+)(?:\.(\d+))?$/.exec(range.trim())
  if (!m) throw new Error(`engines.node must be a plain floor like ">=22.14.0", not ${JSON.stringify(range)}`)
  return `${m[1]}.${m[2]}.${m[3] ?? '0'}`
}

export function belowFloor(found: string | null | undefined, floor: string): boolean {
  const v = (found ?? '').trim().replace(/^v/i, '')
  return /^\d+\.\d+\.\d+/.test(v) && isNewerVersion(floor, v)
}

const CRASH = /(?<!\w)(3221225477|-1073741819|0xC0000005|SIGSEGV)(?!\w)/i

export function isHostCrash(message: string): boolean {
  return CRASH.test(message)
}

export class NodeTooOld extends Error {
  constructor(
    message: string,
    readonly kind: 'refused' | 'crashed',
    readonly found: string | null,
  ) {
    super(message)
    this.name = 'NodeTooOld'
  }
}

type Why = { name: string; found: string | null; floor: string; kind: 'refused' | 'crashed' }

function problem({ name, found, floor, kind }: Why): string {
  if (kind === 'refused' || belowFloor(found, floor)) return `the Node on ${name}${found ? ` (${found})` : ''} is older than ${floor}, the oldest Centralu runs on`
  return `Centralu crashed on start under the Node on ${name}${found ? ` (${found})` : ''}, and ${floor} is the oldest Centralu runs on`
}

export function switchedSentence(o: Why & { node: string }): string {
  return `Centralu installed its own Node ${o.node} on ${o.name}, because ${problem(o)}.`
}

export function updateNodeSentence(o: Why & { reason: string }): string {
  const p = problem(o)
  return `${p[0]!.toUpperCase()}${p.slice(1)}, and this computer did not install its own Node there (${o.reason}): update Node there, and Centralu starts again.`
}
