export function isNewer(a, b) {
  const [coreA, preA] = split(String(a))
  const [coreB, preB] = split(String(b))
  for (let i = 0; i < 3; i++) {
    const x = coreA[i] ?? 0
    const y = coreB[i] ?? 0
    if (x !== y) return x > y
  }
  if (preA === null && preB === null) return false
  if (preA === null) return true
  if (preB === null) return false
  const ia = preA.split('.')
  const ib = preB.split('.')
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    const x = ia[i]
    const y = ib[i]
    if (x === undefined) return false
    if (y === undefined) return true
    const nx = /^\d+$/.test(x) ? Number(x) : null
    const ny = /^\d+$/.test(y) ? Number(y) : null
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx > ny
    } else if (nx !== null) {
      return false
    } else if (ny !== null) {
      return true
    } else if (x !== y) {
      return x > y
    }
  }
  return false
}

export function copyDiffers(pkgVersion, copyVersion) {
  return typeof copyVersion === 'string' && copyVersion !== '' && copyVersion !== pkgVersion
}

function split(raw) {
  let v = raw.trim().replace(/^v/i, '')
  const plus = v.indexOf('+')
  if (plus !== -1) v = v.slice(0, plus)
  const dash = v.indexOf('-')
  const core = (dash === -1 ? v : v.slice(0, dash)).split('.').map(Number)
  const pre = dash === -1 ? null : v.slice(dash + 1)
  return [core, pre]
}

const LOCAL_BUILD = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*\.local\.[1-9]\d*$/

function isLocalBuildVersion(v) {
  return typeof v === 'string' && v.length <= 64 && LOCAL_BUILD.test(v)
}

export function keepsInstalledCopy(target, copyVersion) {
  return isLocalBuildVersion(copyVersion) && isNewer(copyVersion, target)
}
