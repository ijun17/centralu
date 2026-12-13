import { guard, nameOf, unwrap } from './eslint-guard-kit.js'

const NAME_WORDS = new Set(['name', 'project', 'projectName', 'machine', 'branch', 'session'])

function readValue(value) {
  let n = unwrap(value)
  for (;;) {
    if (n?.type === 'ChainExpression') n = unwrap(n.expression)
    else if (n?.type === 'LogicalExpression') n = unwrap(n.left)
    else if (n?.type === 'CallExpression' && nameOf(n.callee) === 'String') n = unwrap(n.arguments[0])
    else return n
  }
}

const NAME_CALLS = new Set(['nameOf', 'labelOf'])

const isName = (n) => NAME_WORDS.has(nameOf(n)) || (n?.type === 'CallExpression' && NAME_CALLS.has(nameOf(n.callee)))

function rootOf(n) {
  let m = unwrap(n)
  while (m?.type === 'MemberExpression' || m?.type === 'ChainExpression') m = unwrap(m.type === 'ChainExpression' ? m.expression : m.object)
  return m?.type === 'Identifier' ? m.name : null
}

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
  { files: ['packages/ui/src/features/approval/**/*.tsx'], ignores: ['**/*.test.tsx'], rules: { 'guard/display-name': ['error', { cards: true }] } },
]
