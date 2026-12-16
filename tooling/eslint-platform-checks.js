import { relative, sep } from 'node:path'
import { OS_NAMED_EXPORTS, OS_PROCESS_USES, REPO_APP_OS_MODULES, REPO_ROOT, isRepoApp, mayTouchOs, osModule, readOsAllowlist, repoAppDoor } from './os-layer.js'

const OS_NAMES = new Set(['aix', 'android', 'cygwin', 'darwin', 'freebsd', 'haiku', 'linux', 'netbsd', 'openbsd', 'sunos', 'win32'])

const isOsName = (node) => node?.type === 'Literal' && typeof node.value === 'string' && OS_NAMES.has(node.value)

const propertyName = (node) => (node.computed ? constantString(node.property) : node.property.name)

const OS_MODULES = new Set(['os', 'node:os'])

export const platformChecks = {
  meta: {
    type: 'problem',
    docs: { description: 'asks which OS this is only in a platform module' },
    messages: {
      read: '{{what}} is read only in a platform module; ask it a question named for what differs (docs/architecture.md §2)',
      compare: "a comparison with '{{name}}' belongs in a platform module; ask it a question named for what differs (docs/architecture.md §2)",
    },
    schema: [],
  },
  create(context) {
    const osNames = new Set()
    const report = (node, messageId, data) => context.report({ node, messageId, data })
    return {
      ImportDeclaration(node) {
        if (!OS_MODULES.has(node.source.value)) return
        for (const s of node.specifiers) {
          if (s.type === 'ImportDefaultSpecifier' || s.type === 'ImportNamespaceSpecifier') osNames.add(s.local.name)
          else if (s.type === 'ImportSpecifier' && ['platform', 'type'].includes(s.imported.name)) {
            report(s, 'read', { what: `os.${s.imported.name}()` })
          }
        }
      },
      MemberExpression(node) {
        const name = propertyName(node)
        if (node.object.type !== 'Identifier') return
        if (node.object.name === 'process' && name === 'platform') report(node, 'read', { what: 'process.platform' })
        else if (osNames.has(node.object.name) && (name === 'platform' || name === 'type')) report(node, 'read', { what: `os.${name}()` })
      },
      BinaryExpression(node) {
        if (!['===', '!==', '==', '!='].includes(node.operator)) return
        const lit = isOsName(node.left) ? node.left : isOsName(node.right) ? node.right : null
        if (lit) report(node, 'compare', { name: lit.value })
      },
      SwitchCase(node) {
        if (isOsName(node.test)) report(node, 'compare', { name: node.test.value })
      },
    }
  },
}

const SAME_ON_EVERY_OS = new Set(['posix', 'win32'])

const importedName = (s) => (s.imported.type === 'Identifier' ? s.imported.name : s.imported.value)

function constantString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? null
  return null
}

export function loadedSpecifier(node) {
  switch (node.type) {
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
      return constantString(node.source)
    case 'ExportNamedDeclaration':
      return node.source ? constantString(node.source) : null
    case 'ImportExpression':
      return constantString(node.source)
    case 'TSExternalModuleReference':
      return constantString(node.expression)
    case 'CallExpression': {
      const c = node.callee
      const made = c.type === 'CallExpression' && (c.callee.type === 'Identifier' ? c.callee.name : c.callee.property?.name) === 'createRequire'
      const loads =
        (c.type === 'Identifier' && c.name === 'require') ||
        made ||
        (c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier' && c.object.name === 'process' && c.property.name === 'getBuiltinModule')
      return loads ? constantString(node.arguments[0]) : null
    }
    default:
      return null
  }
}

function touchedBy(node) {
  const module = osModule(loadedSpecifier(node))
  if (!module) return null
  if (node.type === 'ImportDeclaration') {
    if (node.importKind === 'type') return null
    const specs = node.specifiers
    if (specs.length > 0 && specs.every((s) => s.type === 'ImportSpecifier' && s.importKind === 'type')) return null
    if (module === 'path' && specs.length > 0 && specs.every((s) => s.type === 'ImportSpecifier' && SAME_ON_EVERY_OS.has(importedName(s)))) return null
  }
  if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.exportKind === 'type') return null
  return module
}

const namedExportsModule = (specifier) => {
  const name = typeof specifier === 'string' && specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier
  return typeof name === 'string' && Object.hasOwn(OS_NAMED_EXPORTS, name) ? name : null
}

const PROCESS_MODULES = new Set(['process', 'node:process'])

const patternKey = (p) => (p.type !== 'Property' ? null : p.computed ? constantString(p.key) : p.key.type === 'Identifier' ? p.key.name : constantString(p.key))

const repoPath = (filename) => relative(REPO_ROOT, filename).split(sep).join('/')

let allowlist = null
const osAllowlist = () => (allowlist ??= new Set(readOsAllowlist()))

export const osImports = {
  meta: {
    type: 'problem',
    docs: { description: 'touches the OS only in the OS layer' },
    messages: {
      touch: "'{{module}}' is used only in the OS layer (tooling/os-layer.js); ask the layer for what this needs (docs/architecture.md §2)",
      door: "'{{module}}' is used only in this app's door ({{door}}): start the program through it",
      noDoor: "'{{module}}' is used only in an app's door, and this app has none: add one to tooling/os-layer.js REPO_APP_DOORS",
    },
    schema: [{ type: 'object', properties: { everywhere: { type: 'boolean' } }, additionalProperties: false }],
  },
  create(context) {
    const everywhere = context.options[0]?.everywhere === true
    const file = repoPath(context.filename)
    if (!everywhere && isRepoApp(file)) {
      const door = repoAppDoor(file)
      if (door === file) return {}
      const checkApp = (node) => {
        const module = touchedBy(node)
        if (!module || !REPO_APP_OS_MODULES.includes(module)) return
        if (door) context.report({ node, messageId: 'door', data: { module, door } })
        else context.report({ node, messageId: 'noDoor', data: { module } })
      }
      return { ImportDeclaration: checkApp, ExportNamedDeclaration: checkApp, ExportAllDeclaration: checkApp, ImportExpression: checkApp, CallExpression: checkApp }
    }
    if (!everywhere && mayTouchOs(file, osAllowlist())) return {}
    const report = (node, module) => context.report({ node, messageId: 'touch', data: { module } })
    const check = (node) => {
      const module = touchedBy(node)
      if (module) report(node, module)
    }
    const processNames = new Set()
    const envNames = new Set()
    const namespaces = new Map()
    const sourceCode = context.sourceCode
    const isNodeProcess = (id) => {
      for (let scope = sourceCode.getScope(id); scope; scope = scope.upper) {
        const v = scope.set.get(id.name)
        if (v && v.defs.length > 0) return v.defs.every((d) => d.type === 'ImportBinding') && processNames.has(id.name)
      }
      return id.name === 'process'
    }
    const isProcess = (node) =>
      (node.type === 'Identifier' && isNodeProcess(node)) ||
      (node.type === 'MemberExpression' && node.object.type === 'Identifier' && node.object.name === 'globalThis' && propertyName(node) === 'process')
    const isEnv = (node) =>
      (node.type === 'MemberExpression' && isProcess(node.object) && propertyName(node) === 'env') || (node.type === 'Identifier' && envNames.has(node.name))
    const isPath = (name) => typeof name === 'string' && name.toUpperCase() === 'PATH'
    const reached = (object, key) => {
      if (isProcess(object) && OS_PROCESS_USES.includes(key)) return `process.${key}`
      if (isEnv(object) && isPath(key)) return 'process.env.PATH'
      if (object.type === 'Identifier' && namespaces.has(object.name) && OS_NAMED_EXPORTS[namespaces.get(object.name)].includes(key)) {
        return `${namespaces.get(object.name)}.${key}`
      }
      return null
    }
    const checkPattern = (pattern, object) => {
      for (const p of pattern.properties) {
        const key = patternKey(p)
        const what = key === null ? null : reached(object, key)
        if (what) report(p, what)
        else if (key === 'env' && isProcess(object) && p.value.type === 'ObjectPattern') {
          for (const q of p.value.properties) if (isPath(patternKey(q))) report(q, 'process.env.PATH')
        }
      }
    }
    return {
      ImportDeclaration(node) {
        check(node)
        const spec = loadedSpecifier(node)
        if (node.importKind === 'type') return
        if (PROCESS_MODULES.has(spec)) {
          for (const s of node.specifiers) {
            if (s.type !== 'ImportSpecifier' || importedName(s) === 'default') processNames.add(s.local.name)
            else if (s.importKind === 'type') continue
            else if (OS_PROCESS_USES.includes(importedName(s))) report(s, `process.${importedName(s)}`)
            else if (importedName(s) === 'env') envNames.add(s.local.name)
          }
          return
        }
        const module = namedExportsModule(spec)
        if (!module) return
        for (const s of node.specifiers) {
          if (s.type !== 'ImportSpecifier' || importedName(s) === 'default') namespaces.set(s.local.name, module)
          else if (s.importKind !== 'type' && OS_NAMED_EXPORTS[module].includes(importedName(s))) report(s, `${module}.${importedName(s)}`)
        }
      },
      ExportNamedDeclaration(node) {
        check(node)
        const module = node.exportKind === 'type' ? null : namedExportsModule(loadedSpecifier(node))
        if (!module) return
        for (const s of node.specifiers) {
          const name = s.local.type === 'Identifier' ? s.local.name : s.local.value
          if (s.exportKind !== 'type' && OS_NAMED_EXPORTS[module].includes(name)) report(s, `${module}.${name}`)
        }
      },
      MemberExpression(node) {
        const what = reached(node.object, propertyName(node))
        if (what) report(node, what)
      },
      VariableDeclarator(node) {
        if (node.id.type === 'ObjectPattern' && node.init) checkPattern(node.id, node.init)
      },
      AssignmentExpression(node) {
        if (node.left.type === 'ObjectPattern') checkPattern(node.left, node.right)
      },
      ExportAllDeclaration: check,
      ImportExpression: check,
      CallExpression: check,
      TSExternalModuleReference: check,
    }
  },
}

export default { rules: { 'platform-checks': platformChecks, 'os-imports': osImports } }
