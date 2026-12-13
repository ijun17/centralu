import { RULES_FILE, globToRegExp, parseRules, tierOfFile } from '../scripts/tier.mjs'

export { RULES_FILE }

export const globMatches = (glob, path) => globToRegExp(glob).test(path)

export function tierChanges(before, after, files, moved) {
  const [was, is] = [parseRules(before), parseRules(after)]
  return files.flatMap((f) => {
    const [a, b] = [tierOfFile(f, was).tier, tierOfFile(moved(f), is).tier]
    return a === b ? [] : [{ file: moved(f), was: a, is: b }]
  })
}
