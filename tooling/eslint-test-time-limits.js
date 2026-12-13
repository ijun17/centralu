import { relative } from 'node:path'
import { constInit } from './eslint-const-init.js'

export const EXCEPTIONS = {}

const RUNNERS = new Set(['it', 'test', 'describe', 'beforeAll', 'afterAll', 'beforeEach', 'afterEach'])
const CONFIG_LIMITS = new Set(['testTimeout', 'hookTimeout'])
const WAITS = new Set(['vi.waitFor', 'vi.waitUntil', 'vitest.waitFor', 'vitest.waitUntil', 'expect.poll'])

function keyName(p) {
  if (p.computed) return null
  return p.key.type === 'Identifier' ? p.key.name : typeof p.key.value === 'string' ? p.key.value : null
}

function dotted(callee) {
  if (callee.type !== 'MemberExpression' || callee.computed || callee.object.type !== 'Identifier') return null
  return `${callee.object.name}.${callee.property.name}`
}

function runnerOf(callee) {
  let e = callee
  for (;;) {
    if (e.type === 'Identifier') return e.name
    if (e.type === 'MemberExpression') e = e.object
    else if (e.type === 'CallExpression') e = e.callee
    else return null
  }
}

function limitsOf(object, names) {
  return object.properties.filter((p) => p.type === 'Property' && names.has(keyName(p))).map((p) => p.value)
}

export const scaledBySlow = {
  meta: {
    type: 'problem',
    docs: { description: 'a time limit a test sets for itself is multiplied by SLOW (tooling/test-timing.ts)' },
    messages: {
      unscaled: "a time limit a test sets for itself is multiplied by SLOW, as vitest's defaults are (`{{text}}` → `{{text}} * SLOW`; tooling/test-timing.ts, #845)",
    },
    schema: [],
  },
  create(context) {
    const source = context.sourceCode
    const relativePath = relative(context.cwd, context.filename).replaceAll('\\', '/')
    if (Object.hasOwn(EXCEPTIONS, relativePath)) return {}
    const scaled = (node, depth = 0) => {
      if (/\bSLOW\b/.test(source.getText(node))) return true
      if (node.type !== 'Identifier' || depth > 5) return false
      const found = constInit(source, node)
      return !!found && !found.pattern && scaled(found.init, depth + 1)
    }
    const check = (limit) => {
      if (!scaled(limit)) context.report({ node: limit, messageId: 'unscaled', data: { text: source.getText(limit) } })
    }
    return {
      CallExpression(node) {
        const name = dotted(node.callee)
        if (name === 'vi.setConfig' || name === 'vitest.setConfig') {
          for (const a of node.arguments) if (a.type === 'ObjectExpression') limitsOf(a, CONFIG_LIMITS).forEach(check)
        }
        if (name && WAITS.has(name)) {
          const limit = node.arguments[1]
          if (limit?.type === 'ObjectExpression') limitsOf(limit, new Set(['timeout'])).forEach(check)
          else if (limit) check(limit)
        }
        if (RUNNERS.has(runnerOf(node.callee) ?? '')) {
          const args = node.arguments
          const fn = args.findIndex((a) => a.type === 'ArrowFunctionExpression' || a.type === 'FunctionExpression')
          if (fn < 0) return
          args.forEach((a, i) => {
            if (i > fn && a.type !== 'ObjectExpression') check(a)
            if (i !== fn && a.type === 'ObjectExpression') limitsOf(a, new Set(['timeout'])).forEach(check)
          })
        }
      },
    }
  },
}

export default { rules: { 'scaled-by-slow': scaledBySlow } }
