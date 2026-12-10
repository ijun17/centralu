/**
 * `guard/host-stdout` (HO1, docs/runtime-lessons/host-contract.md): the host's stdout carries the handshake, written by
 * `hostStdout` in lifecycle/start.ts alone. Every other host file is refused `process.stdout` (also through `globalThis`),
 * a console method that writes to stdout, and a `writeSync` or `writeFileSync` to descriptor 1. An alias through a variable
 * is out of a lint's reach.
 */
import { guard } from './eslint-guard-kit.js'

const STDOUT_CONSOLE = new Set(['log', 'info', 'debug', 'dir', 'dirxml', 'table'])
const TO_DESCRIPTOR = new Set(['writeSync', 'writeFileSync'])
const nameOf = (n) => (n?.type === 'Identifier' ? n.name : n?.type === 'Literal' ? String(n.value) : null)
const isProcess = (n) => nameOf(n) === 'process' || (n?.type === 'MemberExpression' && ['globalThis', 'global'].includes(nameOf(n.object)) && nameOf(n.property) === 'process')

const hostStdout = guard('host-stdout', { stdout: "The host's stdout carries the handshake only: write it through hostStdout (lifecycle/start.ts, HO1)" }, (_context, add) => ({
  MemberExpression(node) {
    const name = nameOf(node.property)
    if (name === 'stdout' && isProcess(node.object)) add(node, 'stdout')
    if (nameOf(node.object) === 'console' && STDOUT_CONSOLE.has(name)) add(node, 'stdout')
  },
  CallExpression(node) {
    const callee = node.callee.type === 'MemberExpression' ? nameOf(node.callee.property) : nameOf(node.callee)
    if (TO_DESCRIPTOR.has(callee) && node.arguments[0]?.type === 'Literal' && node.arguments[0].value === 1) add(node, 'stdout')
  },
}))

export const stdoutRules = { 'host-stdout': hostStdout }

export const stdoutConfigs = [
  { files: ['packages/agent-host/src/**/*.{ts,mts}'], ignores: ['**/*.test.ts', '**/*.test-helpers.ts', 'packages/agent-host/src/lifecycle/start.ts'], rules: { 'guard/host-stdout': 'error' } },
]
