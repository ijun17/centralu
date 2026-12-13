import { isNewer } from './semver.mjs'

export function floorOf(range) {
  const m = /^>=\s*(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(range).trim())
  if (!m) throw new Error(`engines.node must be a plain floor like ">=22.14.0", not ${JSON.stringify(range)}`)
  return `${m[1]}.${m[2]}.${m[3] ?? '0'}`
}

export function belowFloor(found, floor) {
  const v = String(found).trim().replace(/^v/i, '')
  if (!/^\d+\.\d+\.\d+/.test(v)) return false
  return isNewer(floor, v)
}

export function oldNodeSentence(found, floor) {
  const v = String(found).replace(/^v/i, '')
  return (
    `centralu serve needs Node ${floor} or newer and this is Node ${v}: update Node on this machine, ` +
    'or link this machine from a Centralu window on another computer, which installs a Node of its own there.'
  )
}
