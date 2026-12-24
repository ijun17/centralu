import { readFileSync, readdirSync } from 'node:fs'
import { ARCHIVE_ALLOWED } from './guard-exceptions.js'
import { guard, relativeFile } from './eslint-guard-kit.js'
import { constInit } from './eslint-const-init.js'

const childrenOf = (sourceCode, node) =>
  (sourceCode.visitorKeys[node.type] ?? []).flatMap((key) => {
    const value = node[key]
    return Array.isArray(value) ? value.filter(Boolean) : value ? [value] : []
  })

function archiveVisitors(context, word, use) {
  const source = context.sourceCode
  const file = relativeFile(context)
  const allowed = ARCHIVE_ALLOWED.map((a, index) => ({ ...a, index, fileRe: new RegExp(a.file), textRe: new RegExp(a.text, 'g') })).filter((a) => a.fileRe.test(file))
  const used = new Set()
  const flagged = (text, node) => {
    let rest = text
    for (const a of allowed) {
      const left = rest.replace(a.textRe, '')
      if (left !== rest && !used.has(a.index)) {
        used.add(a.index)
        use(a.index, node)
      }
      rest = left
    }
    return /trash/i.test(rest)
  }
  const check = (node, text) => {
    if (text === null || text === undefined || !flagged(text, node)) return
    const ancestors = source.getAncestors(node)
    if (ancestors.some((a) => a.type === 'JSXAttribute' && /test-?id/i.test(source.getText(a.name)))) return
    word(node, text.replace(/\s+/g, ' ').trim().slice(0, 100))
  }
  return {
    Literal(node) {
      const parent = node.parent
      if (typeof node.value !== 'string' || ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'TSLiteralType', 'TSImportType'].includes(parent.type)) return
      check(node, node.value)
    },
    TemplateElement: (node) => check(node, node.value.cooked),
    JSXText: (node) => check(node, node.value),
  }
}

const archiveWording = guard('archive-wording', { word: "says \"trash\": what Centralu keeps is the session archive, not rubbish (docs/domain-model.md, #1404): word it as the archive, or list the text in ARCHIVE_ALLOWED if it is about the operating system's bin: «{{text}}»" }, (context, add) =>
  archiveVisitors(context, (node, text) => add(node, 'word', { text }), () => {}),
)

const archiveAllowedUsed = guard('archive-allowed-used', { used: '{{index}}' }, (context, add) => archiveVisitors(context, () => {}, (index, node) => add(node, 'used', { index })))

const behindVariant = (token) => token.includes(':')
const USE = {
  button: 'Button, IconButton, OptionRow, ListRow, Disclosure or Segmented (components/)',
  input: 'TextInput, TextField, CheckRow or Switch (components/)',
  textarea: 'TextComposer (features/session/TextComposer.tsx) for a message',
  select: 'SettingsSelect (features/settings/OtherChoice.tsx)',
  dialog: 'Dialog or Modal (components/), or Popover with a role and a label',
  badge: 'Badge (components/Badge.tsx)',
  capsule: 'Pill (components/Pill.tsx)',
  menu: 'Menu (components/Menu.tsx)',
  popover: 'Popover (components/Popover.tsx), or Menu for a menu',
  surface: 'Surface (components/Surface.tsx)',
}
const RAW_CONTROLS = new Set(['button', 'input', 'textarea', 'select'])
const POPOVER_SHADOWS = new Set(['shadow-(--shadow-popover)', 'shadow-(--shadow-popover-up)'])

const literals = (source, node, seen = new Set()) => {
  const out = []
  const visit = (n) => {
    if (n.type === 'Literal' && typeof n.value === 'string') out.push(n.value)
    else if (n.type === 'TemplateLiteral') {
      n.quasis.forEach((q, i) => {
        out.push(q.value.cooked ?? '')
        if (n.expressions[i]) visit(n.expressions[i])
      })
      return
    } else if (n.type === 'Identifier' && !seen.has(n.name)) {
      const found = constInit(source, n, { anyKind: true })
      if (found && !found.pattern) {
        seen.add(n.name)
        out.push(...literals(source, found.init, seen))
      }
    }
    for (const child of childrenOf(source, n)) visit(child)
  }
  visit(node)
  return out
}
const classTokens = (source, element) =>
  new Set(
    element.attributes
      .filter((a) => a.type === 'JSXAttribute' && source.getText(a.name) === 'className' && a.value)
      .flatMap((a) => literals(source, a.value).join(' ').split(/\s+/))
      .filter((t) => t && !behindVariant(t)),
  )

const handMadeLooks = guard('hand-made-looks', { look: '{{tag}} draws the {{look}} look by hand: use {{use}}' }, (context, add) => {
  const source = context.sourceCode
  return {
    JSXOpeningElement(node) {
      const tag = source.getText(node.name)
      if (RAW_CONTROLS.has(tag)) add(node, 'look', { tag: `<${tag}>`, look: tag, use: USE[tag] }, tag)
      const roleAttr = node.attributes.find((a) => a.type === 'JSXAttribute' && source.getText(a.name) === 'role')
      const role = roleAttr?.value?.type === 'Literal' ? roleAttr.value.value : null
      if (role === 'menu') add(node, 'look', { tag: `<${tag}>`, look: 'menu', use: USE.menu }, 'menu')
      if ((role === 'dialog' || role === 'alertdialog') && /^[a-z]/.test(tag)) add(node, 'look', { tag: `<${tag}>`, look: 'dialog', use: USE.dialog }, 'dialog')
      const tokens = classTokens(source, node)
      const looks = []
      if (tokens.has('uppercase') && tokens.has('text-2xs')) looks.push('badge')
      if (tokens.has('rounded-full') && tokens.has('border')) looks.push('capsule')
      if ([...tokens].some((t) => POPOVER_SHADOWS.has(t))) looks.push('popover')
      if (tokens.has('rounded-lg') && tokens.has('border') && tokens.has('border-line') && tokens.has('bg-surface-raised')) looks.push('surface')
      for (const look of looks) add(node, 'look', { tag: `<${tag}>`, look, use: USE[look] }, look)
    },
  }
})

const FLEX_ROWS = new Set(['OptionRow'])
const nameAndNote = guard('name-and-note', { row: 'two texts side by side that both can be cut, so a name loses letters while its note still has room: write <NameAndNote><span>name</span><span>note</span></NameAndNote> (components/NameAndNote.tsx)' }, (context, add) => {
  const source = context.sourceCode
  const cutTexts = (node) => {
    if (node.type === 'JSXElement') return classTokens(source, node.openingElement).has('truncate') ? 1 : 0
    if (node.type === 'JSXFragment') return node.children.reduce((sum, child) => sum + cutTexts(child), 0)
    if (node.type === 'JSXExpressionContainer') return cutTexts(node.expression)
    if (node.type === 'LogicalExpression') return cutTexts(node.right)
    if (node.type === 'ConditionalExpression') return Math.max(cutTexts(node.consequent), cutTexts(node.alternate))
    return 0
  }
  return {
    JSXElement(node) {
      const tokens = classTokens(source, node.openingElement)
      const row = FLEX_ROWS.has(source.getText(node.openingElement.name)) || ((tokens.has('flex') || tokens.has('inline-flex')) && !tokens.has('flex-col') && !tokens.has('flex-wrap'))
      if (row && node.children.reduce((sum, child) => sum + cutTexts(child), 0) > 1) add(node, 'row')
    },
  }
})

const typeAssertions = guard('type-assertions', { asserted: 'a type assertion (counted per package by `pnpm lint`, which fails over ASSERTIONS in tooling/lint-allowlist.ts; a change that removes some lowers it with `pnpm lint:tighten`)' }, (_context, add) => ({
  TSAsExpression(node) {
    const t = node.typeAnnotation
    if (!(t.type === 'TSTypeReference' && t.typeName.type === 'Identifier' && t.typeName.name === 'const')) add(node, 'asserted')
  },
  TSTypeAssertion: (node) => add(node, 'asserted'),
}))

let protocolNames = null
function protocolExports() {
  if (protocolNames) return protocolNames
  const dir = new URL('../packages/protocol/src/', import.meta.url)
  const strip = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  protocolNames = new Set(
    readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/test-helpers\.ts$/.test(f) && !f.includes('node_modules'))
      .flatMap((f) => [...strip(readFileSync(new URL(f, dir), 'utf8')).matchAll(/^export (?:type|const|interface) (\w+)/gm)].map((m) => m[1])),
  )
  return protocolNames
}

const protocolTypeCopies = guard('protocol-type-copies', { copy: "`{{name}}` is declared here under a name the protocol exports: import it (`import type`) and re-export it if callers use the local name, or give a type that only looks alike a name of its own (#428)" }, (_context, add) => {
  const check = (node) => {
    if (protocolExports().has(node.id.name)) add(node, 'copy', { name: node.id.name })
  }
  return { TSTypeAliasDeclaration: check, TSInterfaceDeclaration: check }
})

export const tsRules = { 'archive-wording': archiveWording, 'archive-allowed-used': archiveAllowedUsed, 'hand-made-looks': handMadeLooks, 'name-and-note': nameAndNote, 'type-assertions': typeAssertions, 'protocol-type-copies': protocolTypeCopies }

const TESTS = ['**/*.test.{ts,tsx,mts}', '**/*test-helpers.ts']

export const tsConfigs = [
  { files: ['packages/{ui,platform,protocol,agent-host}/src/**/*.{ts,tsx}'], ignores: ['**/*.test.{ts,tsx}', '**/*test-helpers.{ts,tsx}'], rules: { 'guard/archive-wording': 'error', 'guard/archive-allowed-used': 'warn' } },
  { files: ['packages/ui/src/**/*.tsx'], ignores: ['**/*.test.tsx', 'packages/ui/src/components/**'], rules: { 'guard/hand-made-looks': 'error', 'guard/name-and-note': 'error' } },
  { files: ['packages/{agent-host,platform}/src/**/*.{ts,tsx}'], ignores: TESTS, rules: { 'guard/protocol-type-copies': 'error' } },
  { files: ['packages/*/src/**/*.{ts,tsx,mts}', 'apps/*/src/**/*.{ts,tsx,mts}'], ignores: [...TESTS, '**/*.d.ts'], rules: { 'guard/type-assertions': 'warn' } },
]
