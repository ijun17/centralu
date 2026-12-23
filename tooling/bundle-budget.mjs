import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const BUNDLE_ALLOWANCE = 30_000

export const BUNDLE_CEILING = 1_900_000

export const GROWTH_DIR = 'tooling/bundle-growth'

export function jsBytesOf(assets) {
  return readdirSync(assets)
    .filter((f) => f.endsWith('.js'))
    .reduce((n, f) => n + statSync(join(assets, f)).size, 0)
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

export function readDeclarations(root) {
  const dir = join(root, GROWTH_DIR)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((name) => {
      const v = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      if (!isObject(v) || !Number.isInteger(v.bytes) || v.bytes <= 0 || typeof v.reason !== 'string' || !v.reason.trim()) {
        throw new Error(`${GROWTH_DIR}/${name} must be { "bytes": <a positive whole number>, "reason": "<why>" }, not ${JSON.stringify(v)}`)
      }
      return { name, bytes: v.bytes, reason: v.reason.trim() }
    })
}

export function readBundleBase(dir) {
  const file = join(dir, 'bundle-size.json')
  if (existsSync(file)) {
    let v
    try {
      v = JSON.parse(readFileSync(file, 'utf8'))
    } catch (e) {
      return { missing: `main's record ${file} is not JSON (${e.message})` }
    }
    if (!isObject(v) || !Number.isInteger(v.bytes) || v.bytes <= 0 || !Array.isArray(v.declared)) {
      return { missing: `main's record ${file} is not a bundle record: ${JSON.stringify(v)}` }
    }
    return { record: { bytes: v.bytes, sha: typeof v.sha === 'string' ? v.sha : null, declared: v.declared.map(String), measured: v.measured === true } }
  }
  const why = join(dir, 'missing.txt')
  return { missing: existsSync(why) ? readFileSync(why, 'utf8').trim() : null }
}

export function writeBundleRecord(dir, record) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'bundle-size.json'), `${JSON.stringify(record)}\n`)
}

const kb = (n) => `${(n / 1000).toFixed(1)} KB`
const sum = (list) => list.reduce((n, d) => n + d.bytes, 0)
const wholeKb = (n) => Math.ceil(n / 1000) * 1000

export function judgeBundle({ bytes, base, declarations, required, allowance = BUNDLE_ALLOWANCE, ceiling = BUNDLE_CEILING }) {
  const problems = []
  const notes = []
  const howTo = (need) =>
    `Find out what grew first (a heavy dependency, a feature larger than it should be). If the growth is meant, ` +
    `add ${GROWTH_DIR}/<your-branch>.json in this pull request: { "bytes": ${need}, "reason": "<what grew, and why it has to>" }. ` +
    `A new file there does not raise the pull request's tier (.centralu/tiers.json "bundle-growth").`
  const roof = ceiling + sum(declarations)
  if (bytes > roof) {
    problems.push(`Centralu's JS is ${bytes} B, over the ceiling of ${roof} B (${ceiling} B and ${declarations.length} declaration(s) in ${GROWTH_DIR}). ${howTo(wholeKb(bytes - roof))}`)
  }
  const record = base?.record
  if (!record) {
    const why = base?.missing ?? "no record of main's bundle was fetched"
    if (required) problems.push(`Centralu's JS (${bytes} B) could not be compared with main's: ${why}. Run the job again once main's verify job has uploaded its bundle-size record.`)
    else notes.push(`Centralu's JS is ${bytes} B; not compared with main's here (${why}). CI's verify job compares it.`)
    return { ok: problems.length === 0, notes, problems }
  }
  const listed = new Set(record.declared)
  const fresh = declarations.filter((d) => !listed.has(d.name))
  const limit = record.bytes + allowance + sum(fresh)
  const grew = bytes - record.bytes
  const against = `main's ${record.bytes} B${record.sha ? ` (${record.sha.slice(0, 8)}${record.measured ? ', measured here' : ''})` : ''}`
  const allowed = `${kb(allowance)}${fresh.length ? ` plus ${kb(sum(fresh))} declared (${fresh.map((d) => d.name).join(', ')})` : ''}`
  const change = `${grew >= 0 ? '+' : ''}${grew} B against ${against}`
  if (bytes > limit) problems.push(`Centralu's JS is ${bytes} B, ${change}: more than the ${allowed} a change may add. ${howTo(wholeKb(bytes - limit))}`)
  else notes.push(`Centralu's JS is ${bytes} B, ${change}; ${allowed} allowed.`)
  const covered = wholeKb(Math.max(0, grew)) + 1000 * fresh.length
  if (sum(fresh) > covered) {
    problems.push(
      `The new declaration(s) ${fresh.map((d) => d.name).join(', ')} add ${sum(fresh)} B, more than this change grew (${change}) ` +
        `rounded up to whole KB, with 1 KB of room each. A declaration raises the ceiling for good, so it says what the change grew: ` +
        (grew > 0 ? `{ "bytes": ${wholeKb(grew)} } at most here.` : 'This change did not grow it, so it needs none.'),
    )
  }
  return { ok: problems.length === 0, notes, problems }
}
