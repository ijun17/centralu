import { relative } from 'node:path'
import { constInit, variableOf } from './eslint-const-init.js'

const NAME = 'CC_DATA_DIR'

export const EXCEPTIONS = {}

function unwrap(node) {
  let n = node
  while (n && (n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression' || n.type === 'TSTypeAssertion' || n.type === 'TSSatisfiesExpression' || n.type === 'ChainExpression')) n = n.expression
  return n
}

const advice = (filename) =>
  /(^|[\\/])e2e[\\/]/.test(filename)
    ? 'pass it in the `env` of the process the scenario starts, not by writing process.env: the next scenario would inherit it'
    : "stub it with vi.stubEnv('CC_DATA_DIR', dir): vitest undoes the stub before the next test"

export const testDataDir = {
  meta: {
    type: 'problem',
    docs: { description: `keeps a test file from assigning or deleting process.env.${NAME} by hand` },
    messages: {
      write: `process.env.${NAME} is written by hand; {{advice}} (#845)`,
      replace: 'process.env is replaced, which drops the data folder every test file is handed; {{advice}} (#845)',
      assign: `this can write ${NAME} by hand (the key or the source cannot be seen); {{advice}} (#845)`,
    },
    schema: [],
  },
  create(context) {
    const source = context.sourceCode
    const data = { advice: advice(context.filename) }
    const relativePath = relative(context.cwd, context.filename).replaceAll('\\', '/')
    if (Object.hasOwn(EXCEPTIONS, relativePath)) return {}
    const report = (node, messageId) => context.report({ node, messageId, data })

    const text = (node, depth = 0) => {
      const n = unwrap(node)
      if (!n || depth > 5) return null
      if (n.type === 'Literal') return typeof n.value === 'string' ? n.value : null
      if (n.type === 'TemplateLiteral') {
        let out = n.quasis[0].value.cooked
        for (const [i, e] of n.expressions.entries()) {
          const part = text(e, depth + 1)
          if (part === null) return null
          out += part + n.quasis[i + 1].value.cooked
        }
        return out
      }
      if (n.type === 'BinaryExpression' && n.operator === '+') {
        const [a, b] = [text(n.left, depth + 1), text(n.right, depth + 1)]
        return a !== null && b !== null ? a + b : null
      }
      if (n.type === 'Identifier') {
        const found = constInit(source, n)
        return found && !found.pattern ? text(found.init, depth + 1) : null
      }
      return null
    }

    const memberKey = (node) => {
      if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : null
      return text(node.property)
    }

    const isProcess = (node, depth = 0) => {
      const n = unwrap(node)
      if (!n || depth > 5) return false
      if (n.type === 'Identifier') {
        if (n.name === 'process') {
          const defs = variableOf(source, n)?.defs ?? []
          if (defs.length === 0 || defs[0].type === 'ImportBinding') return true
        }
        const found = constInit(source, n)
        return !!found && !found.pattern && isProcess(found.init, depth + 1)
      }
      if (n.type === 'MemberExpression' && memberKey(n) === 'process') {
        const object = unwrap(n.object)
        return object?.type === 'Identifier' && (object.name === 'globalThis' || object.name === 'global')
      }
      return false
    }

    const isEnv = (node, depth = 0) => {
      const n = unwrap(node)
      if (!n || depth > 5) return false
      if (n.type === 'MemberExpression') return memberKey(n) === 'env' && isProcess(n.object)
      if (n.type === 'Identifier') {
        const found = constInit(source, n)
        if (!found) {
          const def = variableOf(source, n)?.defs[0]
          return def?.type === 'ImportBinding' && def.node.type === 'ImportSpecifier' && def.node.imported.name === 'env' && /^(node:)?process$/.test(def.parent.source.value)
        }
        if (found.pattern) return !found.pattern.computed && found.pattern.key.type === 'Identifier' && found.pattern.key.name === 'env' && isProcess(found.init)
        return isEnv(found.init, depth + 1)
      }
      return false
    }

    const isDataDir = (node) => {
      const n = unwrap(node)
      return n?.type === 'MemberExpression' && isEnv(n.object) && memberKey(n) === NAME
    }

    const calleeOf = (node) => {
      const n = unwrap(node)
      if (n?.type !== 'MemberExpression' || n.object.type !== 'Identifier') return null
      const method = n.computed ? text(n.property) : n.property.type === 'Identifier' ? n.property.name : null
      return method === null ? null : `${n.object.name}.${method}`
    }

    const mayHoldDataDir = (sourceArg) => {
      const s = unwrap(sourceArg)
      if (s.type !== 'ObjectExpression') return true
      return s.properties.some((p) => {
        if (p.type !== 'Property') return true
        const name = p.computed ? text(p.key) : p.key.type === 'Identifier' ? p.key.name : p.key.value
        return name === null || name === NAME
      })
    }

    return {
      AssignmentExpression(node) {
        if (isDataDir(node.left)) report(node, 'write')
        else if (unwrap(node.left)?.type === 'MemberExpression' && isEnv(node.left)) report(node, 'replace')
      },
      UpdateExpression(node) {
        if (isDataDir(node.argument)) report(node, 'write')
      },
      UnaryExpression(node) {
        if (node.operator === 'delete' && isDataDir(node.argument)) report(node, 'write')
      },
      CallExpression(node) {
        const callee = calleeOf(node.callee)
        const [target, key] = node.arguments
        if (!callee || !target) return
        const keyNamed = () => {
          const name = key ? text(key) : null
          return name === null || name === NAME
        }
        if (callee === 'Object.assign') {
          if (isEnv(target) && node.arguments.slice(1).some(mayHoldDataDir)) report(node, 'assign')
        } else if (['Reflect.set', 'Reflect.deleteProperty', 'Reflect.defineProperty', 'Object.defineProperty'].includes(callee)) {
          if (isEnv(target) && keyNamed()) report(node, 'assign')
          else if (isProcess(target) && key && text(key) === 'env') report(node, 'replace')
        } else if (callee === 'Object.defineProperties') {
          if (isEnv(target) && node.arguments[1] && mayHoldDataDir(node.arguments[1])) report(node, 'assign')
        }
      },
    }
  },
}

export default { rules: { 'data-dir': testDataDir } }
