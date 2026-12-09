/**
 * The parts of scripts/tier.mjs the move script (tooling/module-move.ts) asks of, typed in module-move-tier.d.mts: plain
 * JavaScript, as tier.mjs is.
 */
import { RULES_FILE, globToRegExp, parseRules, tierOfFile } from '../scripts/tier.mjs'

export { RULES_FILE }

/** Whether a tiers.json glob matches a path */
export const globMatches = (glob, path) => globToRegExp(glob).test(path)

/** The files whose review tier the move changes: each file's tier under the old rules, against its new path's under the new */
export function tierChanges(before, after, files, moved) {
  const [was, is] = [parseRules(before), parseRules(after)]
  return files.flatMap((f) => {
    const [a, b] = [tierOfFile(f, was).tier, tierOfFile(moved(f), is).tier]
    return a === b ? [] : [{ file: moved(f), was: a, is: b }]
  })
}
