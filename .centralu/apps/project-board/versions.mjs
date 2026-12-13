const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/

export function parseVersion(text) {
  const m = SEMVER.exec(String(text ?? ''))
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] }
}

const isNum = (s) => /^\d+$/.test(s)

export function compareVersions(a, b) {
  const x = typeof a === 'string' ? parseVersion(a) : a
  const y = typeof b === 'string' ? parseVersion(b) : b
  if (!x || !y) throw new Error(`Not a version: ${!x ? a : b}`)
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] - y[k]
  if (!x.pre.length || !y.pre.length) return (x.pre.length ? -1 : 0) + (y.pre.length ? 1 : 0)
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    if (isNum(p) && isNum(q)) return Number(p) - Number(q)
    if (isNum(p)) return -1
    if (isNum(q)) return 1
    return p < q ? -1 : 1
  }
  return 0
}

export function nextVersion(current) {
  const v = parseVersion(current)
  if (!v) throw new Error(`"${current}" is not a version (major.minor.patch, with an optional -prerelease).`)
  if (!v.pre.length) throw new Error(`${current} has no prerelease part to count up; give the version.`)
  const i = v.pre.findLastIndex(isNum)
  if (i < 0) throw new Error(`${current} has no number in its prerelease part to count up; give the version.`)
  const pre = [...v.pre]
  pre[i] = String(Number(pre[i]) + 1)
  return `${v.major}.${v.minor}.${v.patch}-${pre.join('.')}`
}

export function declaredVersion(text, pattern) {
  const m = new RegExp(pattern, 'm').exec(String(text ?? ''))
  return m?.[1] ?? null
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function sourceScheme(text, { pattern, marker, name } = {}) {
  const t = String(text ?? '')
  const version = pattern ? declaredVersion(t, pattern) : null
  const marked = marker ? new RegExp(marker, 'm').test(t) : false
  if (version !== null && !marked) return { scheme: 'brand', version }
  const id = name ? escape(name) : null
  const declares = id ? new RegExp(`\\b(?:const|let|var|function|class)\\s+${id}\\b|\\b${id}\\s*(?::[^=\\n]*)?=(?![=>])`).test(t) : false
  if (marked && version === null && !declares) return { scheme: 'tag' }
  if (id && !marked && !new RegExp(`\\b${id}\\b`).test(t)) return { scheme: 'tag' }
  const what = name ?? 'the version'
  return {
    scheme: null,
    problem:
      version !== null
        ? `declares ${what} as "${version}" and also imports it from the generated file; it must be one or the other.`
        : `declares ${what} in a form that cannot be read: neither a literal matching ${pattern ?? '(no pattern)'} nor ${marker ? `the line matching ${marker}` : 'a marker (none configured)'}.`,
  }
}

export function pathMatches(pattern, path) {
  const re = String(pattern)
    .split('/')
    .map((seg) => (seg === '**' ? '(?:[^/]+/)*' : `${seg.split('*').map(escape).join('[^/]*')}/`))
    .join('')
  return new RegExp(`^${re.replace(/\/$/, '')}$`).test(path)
}

export const filesNamed = (patterns, all) => all.filter((p) => patterns.some((pat) => pathMatches(pat, p)))

export function releaseNotes(subjects) {
  return subjects.map((s) => String(s).trim()).filter((s) => s && !/^chore\(release\):/.test(s))
}
