import { attributionLines } from './ci.mjs'

const OTHER = String.raw`[\p{L}--[\p{Script=Latin}\p{Script=Greek}\p{Script=Common}\p{Script=Inherited}]]`
const FOREIGN = new RegExp(String.raw`${OTHER}+(?:[\s\p{P}]*${OTHER}+)*`, 'v')

function unquoted(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[^\n]*|$)/gm, '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/(`+)[\s\S]*?\1/g, '')
    .replace(/^ {0,3}>.*$/gm, '')
    .replace(/\bhttps?:\/\/\S+/g, '')
}

export function englishProblems(text, what = 'The text') {
  const m = FOREIGN.exec(unquoted(text))
  if (!m) return []
  const sample = m[0].length > 24 ? `${m[0].slice(0, 24)}…` : m[0]
  return [
    `${what} is not in English ("${sample}"). Write it in English; a word whose exact form matters goes in backticks or a > quote (CONTRIBUTING.md, Language).`,
  ]
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function normalizeWords(words) {
  const seen = new Map()
  for (const w of Array.isArray(words) ? words : []) {
    const s = String(w ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    if (s && !seen.has(s.toLowerCase())) seen.set(s.toLowerCase(), s)
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b))
}

export function privateWordHits(text, words) {
  const t = String(text ?? '')
  return normalizeWords(words).filter((w) => {
    const pattern = escapeRe(w).replace(/ /g, '[\\s_-]+')
    return new RegExp(`(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])`, 'iu').test(t)
  })
}

function privateWordProblems(text, words, what = 'The text') {
  const hits = privateWordHits(text, words)
  if (!hits.length) return []
  return [`${what} contains ${hits.length === 1 ? 'a word' : 'words'} from the private list: ${hits.map((w) => `"${w}"`).join(', ')}. Leave ${hits.length === 1 ? 'it' : 'them'} out or say it in general terms.`]
}

function attributionProblems(text, what = 'The text') {
  const lines = attributionLines(text)
  if (!lines.length) return []
  return [`${what} carries attribution lines (${lines.map((l) => `"${l.trim()}"`).join(', ')}). Remove them: nothing here is signed by a tool (docs/commit-conventions.md).`]
}

export function publicTextProblems(text, words, what = 'The text') {
  return [...englishProblems(text, what), ...privateWordProblems(text, words, what), ...attributionProblems(text, what)]
}

export function foreignBareIssueWarnings(text, repository, what = 'The text') {
  const own = String(repository ?? '').toLowerCase()
  const hits = new Set()
  const named = /(?:\b(?:in|on|from|of|at)\s+)?([\w.-]+\/[\w.-]+)\s+(?:issue\s+|pull request\s+|PR\s+)?#(\d+)\b/gi
  for (const m of String(text ?? '').matchAll(named)) {
    if (m[1].toLowerCase() !== own) hits.add(`${m[1]}#${m[2]}`)
  }
  if (!hits.size) return []
  return [`${what} attributes bare ${[...hits].map((x) => `#${x.slice(x.lastIndexOf('#') + 1)}`).join(', ')} to another repository (${[...hits].join(', ')}). Write the reference as owner/repo#N so it cannot link here by mistake.`]
}

export const DEFAULT_CONVENTIONS = {
  types: ['feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'style', 'build', 'ci', 'chore', 'revert'],
  subjectMax: 72,
  bodyWrap: 72,
}

export function parseConventions(markdown) {
  const text = String(markdown ?? '')
  const types = [...text.matchAll(/^\|\s*`([a-z]+)`\s*\|/gm)].map((m) => m[1])
  const subject = /subject at (\d+) characters or fewer/i.exec(text)
  const wrap = /wrap prose at (\d+) characters/i.exec(text)
  return {
    types: types.length ? types : DEFAULT_CONVENTIONS.types,
    subjectMax: subject ? Number(subject[1]) : DEFAULT_CONVENTIONS.subjectMax,
    bodyWrap: wrap ? Number(wrap[1]) : DEFAULT_CONVENTIONS.bodyWrap,
  }
}

const SUBJECT = /^(?<type>[^\s(:!]+)(?:\((?<scope>[^)]*)\))?(?<bang>!)?: (?<desc>.*)$/
const REPORTED = new Set(['adds', 'fixes', 'updates', 'removes', 'makes', 'moves', 'keeps', 'uses', 'shows', 'lets', 'gives', 'allows', 'handles', 'improves', 'changes', 'renames', 'reads', 'writes', 'runs', 'implements', 'introduces', 'supports', 'ensures', 'prevents', 'refactors', 'cleans', 'bumps', 'drops'])
const ED_OK = new Set(['need', 'embed', 'feed', 'speed', 'seed', 'shred', 'proceed', 'succeed', 'exceed', 'bleed', 'breed', 'shed'])
const ING_OK = new Set(['bring', 'string', 'ring', 'sing', 'sting', 'swing', 'wring', 'cling', 'fling', 'sling'])
const reported = (w) => REPORTED.has(w) || (/^[a-z]{2,}ed$/.test(w) && !ED_OK.has(w)) || (/^[a-z]{3,}ing$/.test(w) && !ING_OK.has(w))

export function subjectProblems(subject, conventions = DEFAULT_CONVENTIONS) {
  const problems = []
  const warnings = []
  const s = String(subject ?? '')
  const m = SUBJECT.exec(s)
  if (!m) {
    problems.push(`The subject "${s}" is not <type>(<scope>): <description>, for example "fix(ui): keep grid focus on the orchestrator".`)
    return { problems, warnings }
  }
  const { type, scope, desc } = m.groups
  if (!conventions.types.includes(type)) problems.push(`"${type}" is not a commit type here. Use one of: ${conventions.types.join(', ')}.`)
  if (scope !== undefined && !/^[a-z0-9][a-z0-9./-]*$/.test(scope)) problems.push(`The scope "${scope}" must be lowercase, one word such as ui or agent-host.`)
  if (!desc.trim()) problems.push('The description after the colon is empty.')
  else {
    if (/^\s/.test(desc) || /\s$/.test(desc)) problems.push('The description has spaces at its start or end.')
    if (/^\p{Lu}/u.test(desc) && !/^\p{Lu}{2,}/u.test(desc)) problems.push(`The description starts with a capital ("${desc.split(' ')[0]}"); it is lowercase.`)
    if (/\.$/.test(desc)) problems.push('The description ends with a period; it has none.')
    const first = desc.trim().split(/\s+/)[0].toLowerCase()
    if (reported(first))
      warnings.push(`"${first}" reads as a report; the description is imperative ("add", not "added" or "adds").`)
  }
  if ([...s].length > conventions.subjectMax) problems.push(`The subject is ${[...s].length} characters; keep it at ${conventions.subjectMax} or fewer.`)
  return { problems, warnings }
}

export function commitProblems(message, conventions = DEFAULT_CONVENTIONS, words = []) {
  const text = String(message ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  const lines = text.split('\n')
  const { problems, warnings } = subjectProblems(lines[0], conventions)
  if (lines.length > 1 && lines[1].trim() !== '') problems.push('The second line must be blank: the subject stands alone, and the body starts after an empty line.')
  let fence = false
  const long = []
  for (const [n, l] of lines.slice(2).entries()) {
    if (/^\s*(`{3,}|~{3,})/.test(l)) fence = !fence
    if (fence || /^\s{4}/.test(l) || /https?:\/\//.test(l) || /^[\w-]+: /.test(l)) continue
    if ([...l].length > conventions.bodyWrap) long.push(n + 3)
  }
  if (long.length) warnings.push(`Body line${long.length === 1 ? '' : 's'} ${long.join(', ')} ${long.length === 1 ? 'is' : 'are'} longer than ${conventions.bodyWrap} characters; wrap prose at ${conventions.bodyWrap}.`)
  problems.push(...publicTextProblems(text, words, 'The message'))
  return { problems, warnings }
}

export const headingKey = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

export function templateSections(template) {
  const out = []
  let current = null
  for (const line of String(template ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const h = /^##\s+(.+?)\s*#*\s*$/.exec(line)
    if (h) {
      current = { heading: h[1], guidance: '' }
      out.push(current)
    } else if (current) current.guidance += `${line}\n`
  }
  for (const s of out) s.guidance = s.guidance.replace(/<!--|-->/g, '').replace(/\s+/g, ' ').trim()
  return out
}

export const CLOSES_HEADING = 'Closes'
const ISSUE_REF = String.raw`(?:https?://github\.com/[\w.-]+/[\w.-]+/issues/\d+|(?:[\w.-]+/[\w.-]+)?#\d+)`
const SEPARATOR = String.raw`(?:[ \t]*,[ \t]*(?:and[ \t]+)?|[ \t]+(?:and[ \t]+|&[ \t]*)?)`
const TICK = '`'
const TICKS = TICK.repeat(3)
const FENCE = String.raw`^[ \t]*(?:${TICKS}|~~~)[\s\S]*?(?:^[ \t]*(?:${TICKS}|~~~)[^\n]*$|(?![\s\S]))`
const INLINE_CODE = String.raw`${TICK}${TICK}[^\n]*?${TICK}${TICK}|${TICK}[^${TICK}\n]*${TICK}`
const closingLists = (after) => new RegExp(String.raw`${FENCE}|${INLINE_CODE}|\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)(:?)[ \t]+(${ISSUE_REF}(?:${SEPARATOR}${ISSUE_REF})+)${after}`, 'gim')
const ANY = closingLists('')
const issueRefs = (list) => list.match(new RegExp(ISSUE_REF, 'g'))

const CLOSING = new RegExp(String.raw`${FENCE}|${INLINE_CODE}|\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+(${ISSUE_REF})`, 'gim')
const NONE = /^none[ \t]*:[ \t]*\S/i
export const CLOSES_FORM = 'Write "Closes #N", one line per issue, or "None: <why it closes no issue>" (a sweep, part of #N).'

export function sectionOf(body, heading) {
  const lines = String(body ?? '').split('\n')
  const text = (from, to) => lines.slice(from, to).join('\n').replace(/<!--[\s\S]*?-->/g, '').trim()
  let fenced = false
  let start = -1
  for (const [i, line] of lines.entries()) {
    if (/^[ \t]*(?:```|~~~)/.test(line)) fenced = !fenced
    else if (!fenced && /^#{1,2}[ \t]/.test(line)) {
      if (start >= 0) return text(start, i)
      if (/^##[ \t]/.test(line) && headingKey(line.slice(2)) === headingKey(heading)) start = i + 1
    }
  }
  return start >= 0 ? text(start) : null
}

export const closesSection = (body) => sectionOf(body, CLOSES_HEADING)

export const VERIFIED_HEADING = 'Verified'
const PRE_PR_PASSED = /^`pnpm pre-pr` passed at [0-9a-f]{7,40}\b.*$/gm
const N = String.raw`\d[\d,]*`
const VITEST_COUNT = new RegExp(
  [
    String.raw`\b${N}\s+(?:test\s+)?files?\b(?:\s+passed)?(?:[,;]?\s*\(?${N}\s+skipped\)?)?[,;:]?[^\n.;()]{0,30}?\b${N}\s+(?:tests?\s+)?passed\b`,
    String.raw`\b${N}\s+(?:test\s+)?files?\s*\(${N}\s+tests?\)\s+passed\b`,
    String.raw`\bpassed\s+${N}\s+files?,\s*${N}\s+tests?\b`,
    String.raw`\bpassed\s+${N}\b[^\n()]{0,30}\(${N}\s+files?\)`,
  ].join('|'),
  'i',
)
const VITEST_FILES = new RegExp(String.raw`\bTest Files\s+${N}\s+passed`, 'i')
const VITEST_TESTS = new RegExp(String.raw`^\s*Tests\s+${N}\s+passed`, 'i')
const commitsIn = (line) => line.match(/\b[0-9a-f]{7,40}\b/g) ?? []

export function vitestCounts(body) {
  const lines = String(sectionOf(body, VERIFIED_HEADING) ?? '').replace(PRE_PR_PASSED, '').split('\n')
  const counts = []
  for (const [i, line] of lines.entries()) {
    if (!VITEST_COUNT.test(line) && !(VITEST_FILES.test(line) && VITEST_TESTS.test(lines[i + 1] ?? ''))) continue
    let commits = commitsIn(line)
    for (let j = i - 1; !commits.length && j >= 0 && lines[j].trim(); j--) if (/:\s*$/.test(lines[j])) commits = commitsIn(lines[j])
    counts.push({ line: line.trim(), commits })
  }
  return counts
}

export function closedIssues(text, repository) {
  const own = String(repository ?? '').toLowerCase()
  const name = (ref) => {
    const m = /(?:github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|([\w.-]+\/[\w.-]+)?#)(\d+)/i.exec(ref)
    const repo = (m[1] ?? m[2] ?? own).toLowerCase()
    return repo === own ? `#${m[3]}` : `${repo}#${m[3]}`
  }
  return [...new Set([...String(text ?? '').matchAll(CLOSING)].filter((m) => m[1]).map((m) => name(m[1])))]
}

export function closesProblems(body, what) {
  const text = closesSection(body)
  if (!text) return [`${what} has ${text === null ? 'no' : 'an empty'} Closes section. ${CLOSES_FORM}`]
  if (NONE.test(text) || closedIssues(text).length) return []
  return [`${what}'s Closes section ("${text.split('\n')[0].slice(0, 80)}") closes no issue: GitHub closes one only after a keyword. ${CLOSES_FORM}`]
}

export const multiClosingWarnings = (text, what = 'The description') =>
  [...String(text ?? '').matchAll(ANY)]
    .filter((m) => m[1])
    .map((m) => {
      const refs = issueRefs(m[3])
      return `${what} says "${m[0]}": GitHub closes only ${refs[0]}, not ${refs.slice(1).join(', ')}. Give each issue its own keyword (${refs.map((r) => `${m[1]} ${r}`).join(', ')}).`
    })

const PLACEHOLDER = /^(?:n\/?a|-+|tbd|todo|none\??|\?+|\.+|…)$/i

const CARRIER = new RegExp(String.raw`(?<![\w&/.-])(?![\w./-]+\.md#)${ISSUE_REF}(?![\w-])|https?://github\.com/[\w.-]+/[\w.-]+/pull/\d+`, 'i')
const DROPPED = /\bdropped:\s*\S/i

export function itemState(text, ticked = false) {
  if (ticked) return 'ticked'
  if (DROPPED.test(String(text))) return 'dropped'
  return CARRIER.test(String(text)) ? 'carried' : null
}

function plannedProblems(text, heading) {
  if (/^(?:plan items left:\s*)?none(?:\.|:[^\n]*)?$/i.test(text)) return []
  if (!text) return [`"${heading}" is empty. Name each planned item this change does not build with the issue that carries it (#N), or "dropped: <why>"; or "None" when it builds all of it.`]
  const bad = text.split('\n').filter((l) => l.trim() && !itemState(l))
  return bad.length ? [`"${heading}" has ${bad.length === 1 ? 'a line' : 'lines'} naming no issue (#N) and not saying "dropped: <why>": ${bad.map((l) => `"${l.trim().slice(0, 80)}"`).join(', ')}.`] : []
}

const REQUIRED = {
  'Not exercised': (text, heading) =>
    !text || PLACEHOLDER.test(text) ? [`"${heading}" is ${text ? `only "${text}"` : 'empty'}. Name the surfaces this change touches that you did not run (the packaged app, another platform, a live model session), or "Nothing" when that is true.`] : [],
  'Planned, not built': plannedProblems,
}

export function fillTemplate(template, sections) {
  const heads = templateSections(template)
  const given = new Map()
  const problems = []
  const warnings = []
  for (const [k, v] of Object.entries(sections ?? {})) {
    if (v === undefined || v === null) continue
    const key = headingKey(k)
    if (!heads.some((h) => headingKey(h.heading) === key)) {
      problems.push(`The template has no heading "${k}". Its headings: ${heads.map((h) => h.heading).join(', ')}.`)
      continue
    }
    given.set(key, String(v).replace(/<!--[\s\S]*?-->/g, '').trim())
  }
  const parts = []
  for (const h of heads) {
    const key = headingKey(h.heading)
    const text = given.get(key) ?? ''
    const rule = Object.entries(REQUIRED).find(([r]) => headingKey(r) === key)?.[1]
    const must = Boolean(rule)
    const keep = /keep the heading/i.test(h.guidance)
    const said = rule ? rule(text, h.heading) : []
    if (said.length) problems.push(...said)
    else if (keep && !text) problems.push(`"${h.heading}" is empty, and the template keeps it: ${h.guidance}`)
    if (!text) {
      if (!must && !keep) warnings.push(`"${h.heading}" is left out.`)
      continue
    }
    parts.push(`## ${h.heading}\n\n${text}`)
  }
  if (!heads.length) problems.push('The pull request template has no "## " headings to fill.')
  return { body: parts.join('\n\n'), problems, warnings }
}
