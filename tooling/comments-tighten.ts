/**
 * tooling/comments-held.js, what guard/comments lets through for now, as `pnpm comments:tighten` writes it: each line only lowered
 * or taken out, never raised or added. The merge queue runs it on a conflict in the file (#2744); a raise fails it.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'
import { COMMENT_SHARE_HELD, COMMENTS_LEFT } from './comments-held.js'
import { COMMENT_SHARE_PCT, commentPctOf, guardConfigs } from './eslint-guards.js'
import { isMain } from '../scripts/is-main.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const COMMENTS_HELD = 'tooling/comments-held.js'

export type Held = { left: readonly string[]; share: Readonly<Record<string, number>> }

/** What tooling/comments-held.js holds as this process loaded it */
export const heldNow = (): Held => ({ left: COMMENTS_LEFT, share: COMMENT_SHARE_HELD.files })

/** Which of `files` git tracks in `root`: a file only on disk is no file of the repository */
function trackedOf(root: string, files: readonly string[]): Set<string> {
  const listed = files.length > 0 ? execFileSync('git', ['ls-files', '--', ...files], { cwd: root, encoding: 'utf8' }) : ''
  return new Set(listed.split('\n').filter((f) => f && existsSync(join(root, f))))
}

/** The share guard/comments holds a file to now (`commentPctOf`): null when it is not tracked or held to none, undefined when it does not parse */
function shareOf(root: string, file: string, tracked: ReadonlySet<string>): number | null | undefined {
  return tracked.has(file) ? commentPctOf(readFileSync(join(root, file), 'utf8'), file) : null
}

/** The files of `files` guard/comments finds nothing in, read as the rule reads them once a file leaves COMMENTS_LEFT */
export async function clearedOf(root: string, files: readonly string[]): Promise<string[]> {
  if (files.length === 0) return []
  const bare = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ['**/*.{ts,tsx,mts,cts}'], languageOptions: { parser: tseslint.parser } },
      { linterOptions: { noInlineConfig: true } },
      // The block that switches the rule on, as the guard pass has it, without the files it leaves
      ...guardConfigs.filter((c) => 'guard/comments' in c.rules).map(({ ignores: _left, ...c }) => c),
    ],
  })
  const results = await bare.lintFiles(files.map((f) => join(root, f)))
  // A file that does not parse is not cleared: the rule never read it
  return results.filter((r) => r.fatalErrorCount === 0 && !r.messages.some((m) => m.ruleId === 'guard/comments')).map((r) => relative(root, r.filePath).split(sep).join('/'))
}

/**
 * `held` with every share lowered to `shareNow` (taken out when it is null, or at the guard's own share or under; kept when
 * undefined, a text that does not parse), and every left file taken out that is gone or `cleared`. A share above its line is
 * kept and named in `raised`.
 */
export function tighten(held: Held, shareNow: (file: string) => number | null | undefined, cleared: ReadonlySet<string>, gone: (file: string) => boolean): { next: Held; raised: string[] } {
  const raised: string[] = []
  const share: Record<string, number> = {}
  for (const [file, line] of Object.entries(held.share)) {
    const now = shareNow(file)
    if (now === undefined) {
      share[file] = line
      continue
    }
    if (now === null || now <= COMMENT_SHARE_PCT) continue
    if (now > line) raised.push(`${file}: ${now}% of comment lines, over its line of ${line}`)
    share[file] = Math.min(now, line)
  }
  return { next: { left: held.left.filter((f) => !gone(f) && !cleared.has(f)), share }, raised }
}

/** The text of tooling/comments-held.js for `held`, its lines sorted */
export function formatHeld(held: Held): string {
  const left = [...held.left].sort().map((f) => `  '${f}',`)
  const share = Object.keys(held.share)
    .sort()
    .map((f) => `    '${f}': ${held.share[f]},`)
  return [
    '/**',
    ' * What guard/comments (tooling/eslint-guards.js) lets through for now (#2355). Written by `pnpm comments:tighten`',
    ' * (tooling/comments-tighten.ts), which only lowers and takes out: a line raised or added by hand is a review\'s to judge.',
    ' */',
    '',
    '/**',
    ' * Files inside a swept folder that guard/comments does not read yet, because another change is editing them or their header cannot be',
    ' * changed without a tool reading it as a comment it must keep; each sweep removes the lines it clears',
    ' */',
    'export const COMMENTS_LEFT = [',
    ...left,
    ']',
    '',
    '/**',
    ` * The source files \`guard/comments\` holds above its ${COMMENT_SHARE_PCT}% share of comment lines, each at its share now. Most are`,
    ' * type declarations whose fields each keep one line the type cannot say (what absence means, what an older peer does, a',
    ' * unit, a security consequence); the rest keep platform facts, races or measured numbers. The guard holds each number as a',
    ' * ceiling, and tooling/guards-checks.test.ts fails until a change that brings a file down lowers its line (at or under',
    ` * ${COMMENT_SHARE_PCT}%, removes it).`,
    ' */',
    'export const COMMENT_SHARE_HELD = {',
    '  files: {',
    ...share,
    '  },',
    '}',
    '',
  ].join('\n')
}

/** Writes the tightened file into `root`; answers the raises, and writes nothing when there is one */
export async function tightenFile(root: string, held: Held): Promise<string[]> {
  const tracked = trackedOf(root, [...held.left, ...Object.keys(held.share)])
  const present = held.left.filter((f) => tracked.has(f))
  const cleared = new Set(await clearedOf(root, present))
  const { next, raised } = tighten(held, (f) => shareOf(root, f, tracked), cleared, (f) => !tracked.has(f))
  if (raised.length === 0) writeFileSync(join(root, COMMENTS_HELD), formatHeld(next))
  return raised
}

if (isMain(import.meta.url)) {
  const raised = await tightenFile(ROOT, heldNow())
  for (const r of raised) console.error(r)
  if (raised.length > 0) console.error(`${COMMENTS_HELD} is not written: a raise is a review's to judge, not the queue's`)
  process.exitCode = raised.length > 0 ? 1 : 0
}
