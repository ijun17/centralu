/**
 * `guard/display-name` (#2755, docs/security-boundaries/untrusted-text.md): a name shown on a card, a sender line or a
 * frame goes through `displayName`, which leaves no hidden character in it, the joiners included. `oneLineText` keeps
 * the joiners, so a name read through it can pass for another (`ad<U+00AD>min`). Refused: `oneLineText` given a value
 * read as a name, by the name it is read under (`x.name`, `name`, `p.project`, `s.machine`, ..., a call of `nameOf` or `labelOf`),
 * also behind `??`, `||`, `String()` or `?.`, and inside a template literal. On an approval card (ui/features/approval),
 * a name field of the `detail` rendered in JSX or a template literal is refused too: the card renders what core builds. A name reached under another word is out of a lint's reach.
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

/** The calls that answer a name or a label made of names */
const NAME_CALLS = new Set(['nameOf', 'labelOf'])

/** A value read under a name's word, or a call that answers one */
const isName = (n) => NAME_WORDS.has(nameOf(n)) || (n?.type === 'CallExpression' && NAME_CALLS.has(nameOf(n.callee)))

/** The variable a member read starts from: `detail` of `detail.to.name` */
function rootOf(n) {
  let m = unwrap(n)
  while (m?.type === 'MemberExpression' || m?.type === 'ChainExpression') m = unwrap(m.type === 'ChainExpression' ? m.expression : m.object)
  return m?.type === 'Identifier' ? m.name : null
}

/** A name field of an approval's `detail`, rendered as it came: the card shows only what core builds (`cardName`) */
const isRawDetailName = (n) => {
  const v = unwrap(n?.type === 'ChainExpression' ? n.expression : n)
  return v?.type === 'MemberExpression' && NAME_WORDS.has(nameOf(v)) && rootOf(v) === 'detail'
}

const displayNames = guard('display-name', {
  name: 'A name goes on one line through displayName (@cc/protocol, #2755): oneLineText keeps the joiners that make one name pass for another',
  card: "An approval card renders the names core builds (cardName, projectAccessNotes, projectCardText), never a detail's name field (#2755)",
}, (context, add) => ({
  JSXExpressionContainer(node) {
    if (context.options[0]?.cards && isRawDetailName(node.expression)) add(node, 'card')
  },
  TemplateLiteral(node) {
    if (context.options[0]?.cards) for (const e of node.expressions) if (isRawDetailName(e)) add(e, 'card')
  },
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
  // The approval cards: a name field of the detail is not rendered as it came
  { files: ['packages/ui/src/features/approval/**/*.tsx'], ignores: ['**/*.test.tsx'], rules: { 'guard/display-name': ['error', { cards: true }] } },
]
