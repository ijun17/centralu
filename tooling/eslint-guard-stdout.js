/**
 * `guard/host-stdout` (HO1, docs/runtime-lessons/host-contract.md): the host's stdout carries the handshake, written by
 * `hostStdout` in lifecycle/start.ts alone. Every other host file is refused `process.stdout` (also through `globalThis`,
 * an import of `process` or `node:process` under any name, or a destructuring), a console method that writes to stdout,
 * a `writeSync` or `writeFileSync` to descriptor 1, and an options object naming `fd: 1` (a stream opened on it). An
 * alias through a variable is out of a lint's reach.
 */
import { guard } from './eslint-guard-kit.js'

// Node's console: these print through stdout; warn, error, trace and assert print to stderr
const STDOUT_CONSOLE = new Set(['log', 'info', 'debug', 'dir', 'dirxml', 'table', 'count', 'group', 'groupCollapsed', 'timeEnd', 'timeLog'])
const TO_DESCRIPTOR = new Set(['writeSync', 'writeFileSync'])
const PROCESS_MODULES = new Set(['process', 'node:process'])
const nameOf = (n) => (n?.type === 'Identifier' ? n.name : n?.type === 'Literal' ? String(n.value) : null)
const isOne = (n) => n?.type === 'Literal' && n.value === 1

const hostStdout = guard('host-stdout', { stdout: "The host's stdout carries the handshake only: write it through hostStdout (lifecycle/start.ts, HO1)" }, (_context, add) => {
  // The names `process` goes by in this file: its global, and a default or namespace import of the module
  const processNames = new Set(['process'])
  const isProcess = (n) =>
    processNames.has(nameOf(n)) || (n?.type === 'MemberExpression' && ['globalThis', 'global'].includes(nameOf(n.object)) && nameOf(n.property) === 'process')
  return {
    ImportDeclaration(node) {
      if (!PROCESS_MODULES.has(node.source.value)) return
      for (const s of node.specifiers) {
        if (s.type === 'ImportSpecifier' && nameOf(s.imported) === 'stdout') add(s, 'stdout')
        else if (s.type !== 'ImportSpecifier') processNames.add(s.local.name)
      }
    },
    VariableDeclarator(node) {
      if (node.id.type !== 'ObjectPattern' || !isProcess(node.init)) return
      for (const p of node.id.properties) if (p.type === 'Property' && nameOf(p.key) === 'stdout') add(p, 'stdout')
    },
    MemberExpression(node) {
      const name = nameOf(node.property)
      if (name === 'stdout' && isProcess(node.object)) add(node, 'stdout')
      if (nameOf(node.object) === 'console' && STDOUT_CONSOLE.has(name)) add(node, 'stdout')
    },
    CallExpression(node) {
      const callee = node.callee.type === 'MemberExpression' ? nameOf(node.callee.property) : nameOf(node.callee)
      if (TO_DESCRIPTOR.has(callee) && isOne(node.arguments[0])) add(node, 'stdout')
    },
    Property(node) {
      if (node.parent.type === 'ObjectExpression' && nameOf(node.key) === 'fd' && isOne(node.value)) add(node, 'stdout')
    },
  }
})

export const stdoutRules = { 'host-stdout': hostStdout }

export const stdoutConfigs = [
  { files: ['packages/agent-host/src/**/*.{ts,mts}'], ignores: ['**/*.test.ts', '**/*.test-helpers.ts', 'packages/agent-host/src/lifecycle/start.ts'], rules: { 'guard/host-stdout': 'error' } },
]
