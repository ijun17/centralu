/**
 * `guard/display-name` (#2755, docs/security-boundaries/untrusted-text.md): a name shown on a card, a sender line or a
 * frame goes through `displayName`, which leaves no hidden character in it, the joiners included. `oneLineText` keeps
 * the joiners, so a name read through it can pass for another (`ad<U+00AD>min`). Refused: `oneLineText` given a value
 * read as a name, by the name it is read under (`x.name`, `name`, `p.project`, `s.machine`, ..., a call of `nameOf`),
 * also behind `??`, `||`, `String()` or `?.`, and inside a template literal. A name reached under another word is out of a lint's reach.
 */
import { guard, nameOf, unwrap } from './eslint-guard-kit.js'

const NAME_WORDS = new Set(['name', 'project', 'projectName', 'machine', 'branch', 'session'])

/** The value read in `value`: its left side behind `??` or `||`, its argument inside `String()`, through `?.` */
function readValue(value) {
  let n = unwrap(value)
  for (;;) {
    if (n?.type === 'ChainExpression') n = unwrap(n.expression)
    else if (n?.type === 'LogicalExpression') n = unwrap(n.left)
    else if (n?.type === 'CallExpression' && nameOf(n.callee) === 'String') n = unwrap(n.arguments[0])
    else return n
  }
}

/** A value read under a name's word, or a call of `nameOf` */
const isName = (n) => NAME_WORDS.has(nameOf(n)) || (n?.type === 'CallExpression' && nameOf(n.callee) === 'nameOf')

const displayNames = guard('display-name', { name: 'A name goes on one line through displayName (@cc/protocol, #2755): oneLineText keeps the joiners that make one name pass for another' }, (_context, add) => ({
  CallExpression(node) {
    if (nameOf(node.callee) !== 'oneLineText') return
    const value = readValue(node.arguments[0])
    const parts = value?.type === 'TemplateLiteral' ? value.expressions.map(readValue) : [value]
    if (parts.some(isName)) add(node, 'name')
  },
}))

export const nameRules = { 'display-name': displayNames }

export const nameConfigs = [
  { files: ['packages/*/src/**/*.{ts,tsx,mts}'], ignores: ['**/*.test.ts', '**/*.test.tsx', '**/*.test-helpers.ts'], rules: { 'guard/display-name': 'error' } },
]
