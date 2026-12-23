import { posix } from 'node:path'
import { guard, keyOf, nameOf, plain, relativeFile, stringNodes, unwrap } from './eslint-guard-kit.js'
import { noComments } from './eslint-no-comments.js'
import { constInit, variableOf } from './eslint-const-init.js'
import { declaredRpcMethods } from './rpc-methods.js'
import { tsConfigs, tsRules } from './eslint-guards-ts.js'
import { stdoutConfigs, stdoutRules } from './eslint-guard-stdout.js'
import { MINIAPP_CONTRACT, MINIAPP_RUNTIME } from './modules.js'
import { nameConfigs, nameRules } from './eslint-guard-names.js'

const noHandSplit = guard('no-hand-split', { hand: "`.{{method}}('/')` takes a path apart on a hardcoded separator: use wireSegments · wireBaseName · wireJoin from @cc/protocol (#47)" }, (_context, add) => ({
  CallExpression(node) {
    const method = nameOf(node.callee)
    if (node.callee.type !== 'MemberExpression' || (method !== 'split' && method !== 'join')) return
    if (node.arguments.length === 1 && plain(unwrap(node.arguments[0])) === '/') add(node, 'hand', { method })
  },
}))

const uiNoOs = guard('ui-no-os', { os: '{{what}} asks which OS this is: an OS difference belongs in the @cc/platform port or on the Rust side (docs/architecture.md §2)' }, (_context, add) => ({
  MemberExpression(node) {
    const property = nameOf(node)
    const owner = nameOf(node.object)
    if ((property === 'platform' && (owner === 'process' || owner === 'navigator')) || (property === 'userAgentData' && owner === 'navigator')) add(node, 'os', { what: `${owner}.${property}` })
  },
  Identifier(node) {
    if (node.name === 'isMac') add(node, 'os', { what: 'isMac' })
  },
  JSXIdentifier(node) {
    if (node.name === 'isMac') add(node, 'os', { what: 'isMac' })
  },
  Literal(node) {
    if (node.value === 'isMac' && (node.parent?.key === node || (node.parent?.type === 'MemberExpression' && node.parent.property === node))) add(node, 'os', { what: 'isMac' })
  },
}))

const uiNoKeyGlyphs = guard('ui-no-key-glyphs', { glyph: 'a keyboard key name is written onto the screen: use <Kbd mod /> · <Kbd alt /> or useShortcut() (#32)' }, (_context, add) =>
  stringNodes((node, text) => {
    if (/[⌘⌥]/.test(text)) add(node, 'glyph')
  }),
)

function startOf(node) {
  const n = unwrap(node)
  if (n?.type === 'BinaryExpression') return startOf(n.left)
  if (n?.type === 'Literal') return typeof n.value === 'number' ? String(n.value) : typeof n.value === 'string' ? n.value : ''
  if (n?.type === 'TemplateLiteral') return n.quasis[0].value.cooked ?? ''
  return ''
}

const SIZE = /(?<![\w-])(?:text|leading)-\[[^\]\s]+\]/g
const uiTypeScale = guard('ui-type-scale', { size: '{{what}} is a size outside the type scale: use a token from styles/index.css, or add the exception with its reason to tooling/guard-exceptions.js' }, (_context, add) => ({
  ...stringNodes((node, text) => {
    for (const m of text.matchAll(SIZE)) {
      if (m[0].startsWith('text-[') && !/^text-\[(?:[\d.]+|\$\{\})(px|rem|em)\]$/.test(m[0])) continue
      add(node, 'size', { what: m[0] }, m[0])
    }
  }),
  Property(node) {
    if (keyOf(node) !== 'fontSize') return
    if (/^\d/.test(startOf(node.value))) add(node, 'size', { what: 'fontSize: ' + startOf(node.value) }, 'fontSize')
  },
}))

const CORNER = /(?<![\w-])rounded(?:-[trblse]{1,2})?-\[[^\]\s]+\]/g
const uiRadiusScale = guard('ui-radius-scale', { corner: '{{what}} writes a corner as a value: use a --radius-* token (rounded-sm, -md, -lg, -field, -bubble, -full)' }, (_context, add) => ({
  ...stringNodes((node, text) => {
    for (const m of text.matchAll(CORNER)) add(node, 'corner', { what: m[0] })
  }),
  Property(node) {
    if (keyOf(node) === 'borderRadius') add(node, 'corner', { what: 'borderRadius' })
  },
}))

const CHILD_PROCESS = /^(?:node:)?child_process$/
const STARTERS = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'])

const hiddenChildren = guard(
  'hidden-children',
  {
    start: '`{{name}}(…)` starts a process without `windowsHide: true` in its own options: a console program the host starts opens a window of its own on Windows (#983)',
    unnamed: "child_process is reached other than by importing its functions by name, so its calls cannot be checked: import { spawn } from 'node:child_process' (#983)",
  },
  (context, add) => {
    const source = context.sourceCode
    const starters = new Set()
    return {
      ImportDeclaration(node) {
        if (!CHILD_PROCESS.test(node.source.value) || node.importKind === 'type') return
        for (const spec of node.specifiers) {
          if (spec.type !== 'ImportSpecifier') add(spec, 'unnamed')
          else if (spec.importKind !== 'type' && STARTERS.has(spec.imported.name ?? spec.imported.value)) starters.add(source.getDeclaredVariables(spec)[0])
        }
      },
      ImportExpression(node) {
        if (CHILD_PROCESS.test(plain(node.source) ?? '')) add(node, 'unnamed')
      },
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type === 'TSExternalModuleReference' && CHILD_PROCESS.test(plain(node.moduleReference.expression) ?? '')) add(node, 'unnamed')
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require' && CHILD_PROCESS.test(plain(node.arguments[0]) ?? '')) add(node, 'unnamed')
      },
      'Program:exit'() {
        for (let grew = true; grew; ) {
          grew = false
          for (const variable of [...starters]) {
            for (const ref of variable.references) {
              const call = ref.identifier.parent
              if (call?.type !== 'CallExpression' || call.arguments[0] !== ref.identifier || nameOf(call.callee) !== 'promisify') continue
              const declarator = call.parent
              if (declarator?.type !== 'VariableDeclarator' || declarator.id.type !== 'Identifier') continue
              const made = source.getDeclaredVariables(declarator)[0]
              if (made && !starters.has(made)) {
                starters.add(made)
                grew = true
              }
            }
          }
        }
        for (const variable of starters) {
          for (const ref of variable.references) {
            const call = ref.identifier.parent
            if (call?.type !== 'CallExpression' || call.callee !== ref.identifier) continue
            const hidden = call.arguments.some(
              (a) => a.type === 'ObjectExpression' && a.properties.some((p) => keyOf(p) === 'windowsHide' && !(unwrap(p.value).type === 'Literal' && unwrap(p.value).value === false)),
            )
            if (!hidden) add(call, 'start', { name: variable.name })
          }
        }
      },
    }
  },
)

const GIT_STARTERS = new Set(['execFile', 'execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync'])
const gitStart = guard('git-start', { git: 'git is started here by name: go through runGit in dev-services/git-exec.ts, which locks it before trust (#407)' }, (_context, add) => ({
  CallExpression(node) {
    const callee = nameOf(node.callee)
    const first = plain(unwrap(node.arguments[0]))
    if ((callee === 'programPath' && first === 'git') || (GIT_STARTERS.has(callee) && /^git(?:\.exe)?$/.test(first ?? ''))) add(node, 'git')
  },
}))

const agentStart = guard('agent-start', { start: 'an agent process is started here: go through SessionStarts.bringUp (sessions/session-start.ts), which holds the time limit and the undo (#2953)' }, (_context, add) => ({
  CallExpression(node) {
    if (node.callee.type === 'MemberExpression' && nameOf(node.callee) === 'createSession' && nameOf(unwrap(node.callee.object)) === 'adapter') add(node, 'start')
  },
}))

const moduleName = (n) => (n.type === 'Identifier' ? n.name : n.value)
const BIND = "a read takes a project's workspace (ProjectFiles.workspace), which binds its trust (#407)"
const repoPrograms = guard('repo-programs', { set: `allowRepoPrograms is set here: ${BIND}`, bind: `boundGit is called here: ${BIND}` }, (_context, add) => ({
  Property(node) {
    if (node.parent.type === 'ObjectExpression' && keyOf(node) === 'allowRepoPrograms') add(node, 'set')
  },
  AssignmentExpression(node) {
    if (node.left.type === 'MemberExpression' && nameOf(node.left) === 'allowRepoPrograms') add(node, 'set')
  },
  CallExpression(node) {
    if (nameOf(node.callee) === 'boundGit') add(node, 'bind')
  },
  ImportSpecifier(node) {
    if (node.importKind !== 'type' && node.parent.importKind !== 'type' && moduleName(node.imported) === 'boundGit') add(node, 'bind')
  },
  ExportSpecifier(node) {
    if (moduleName(node.local) === 'boundGit') add(node, 'bind')
  },
}))

const PROBE_FREE = /^(?:git|node|gpgv)(?:\.exe)?$/

const STARTS_NOTHING = /^(?:ps|reg|plutil)(?:\.exe)?$/

const timedStart = guard('timed-start', {
  timed: "'timeout' (or options spread from elsewhere, which may carry one) on a started program ends its pid only, and what it started runs on: use os.processes.run with timeoutMs (os/exec.js execText for a short question)",
  probe: 'a program asked its version or help through child_process or runSync can wait forever (a sign-in, the network, a first run) and nothing ends it: use execText (os/exec.js), which bounds it and ends its tree',
  sync: "runSync and execTextSync end the pid only, so they run only a program that starts nothing (STARTS_NOTHING in tooling/eslint-guards.js, by name): use os.processes.run or execText (os/exec.js), which end the tree",
}, (context, add) => {
  const timed = (context.options[0] ?? {}).timed !== false
  const sync = (context.options[0] ?? {}).sync !== false
  const pidOnly = new Set(['runSync', 'execTextSync'])
  const startsNothing = (node) => {
    const command = unwrap(node)
    const named = command?.type === 'CallExpression' && nameOf(command.callee) === 'systemTool' && unwrap(command.arguments[0])?.type === 'ArrayExpression'
      ? plain(unwrap(unwrap(command.arguments[0]).elements.at(-1)))
      : plain(command)
    return STARTS_NOTHING.test((named ?? '').split(/[\\/]/).at(-1) ?? '')
  }
  const handedOn = (node, command) => {
    if (command?.type !== 'Identifier' || !/[\\/]os[\\/]exec\.ts$/.test(context.filename)) return false
    let fn = node.parent
    while (fn && !/Function/.test(fn.type)) fn = fn.parent
    return !!fn && pidOnly.has(fn.id?.name) && fn.params.some((p) => p.type === 'Identifier' && p.name === command.name)
  }
  const made = new Set()
  const probeFree = (node) => {
    const command = unwrap(node)
    if (command?.type === 'MemberExpression' && nameOf(command.object) === 'process' && nameOf(command) === 'execPath') return true
    return PROBE_FREE.test((plain(command) ?? '').trim().split(/\s+/)[0] ?? '')
  }
  const PROBE_FLAG = /^(?:--version(?:=.*)?|--help)$/
  const PROBE_FIRST = /^(?:-v|version)$/
  const probing = (word, at) => PROBE_FLAG.test(word) || (at === 0 && PROBE_FIRST.test(word))
  return {
    VariableDeclarator(node) {
      const init = node.init && unwrap(node.init)
      if (init?.type === 'CallExpression' && nameOf(init.callee) === 'promisify' && node.id.type === 'Identifier' && GIT_STARTERS.has(nameOf(unwrap(init.arguments[0]) ?? init))) made.add(node.id.name)
    },
    CallExpression(node) {
      const callee = nameOf(node.callee)
      const starter = GIT_STARTERS.has(callee) || made.has(callee)
      if (!starter && !pidOnly.has(callee)) return
      const line = plain(unwrap(node.arguments[0])) ?? ''
      const asked =
        node.arguments.some((a) => a.type === 'ArrayExpression' && a.elements.some((e, at) => e && probing(plain(unwrap(e)) ?? '', at))) ||
        line.trim().split(/\s+/).slice(1).some((word, at) => probing(word, at))
      if (asked && !probeFree(node.arguments[0])) add(node, 'probe')
      else if (sync && pidOnly.has(callee) && !startsNothing(node.arguments[0]) && !handedOn(node, unwrap(node.arguments[0]))) add(node, 'sync')
      if (!timed || !starter) return
      for (const a of node.arguments) {
        if (a.type === 'ObjectExpression' && a.properties.some((p) => (p.type === 'SpreadElement' && callee !== 'spawn') || (p.type === 'Property' && keyOf(p) === 'timeout'))) add(node, 'timed')
      }
    },
  }
})

const noHandCodedError = guard('no-hand-coded-error', { coded: 'a coded error is assembled by hand: build it with rpcError (host) or mockError (mock), which type the code (#850)' }, (_context, add) => ({
  CallExpression(node) {
    const callee = node.callee
    if (callee.type !== 'MemberExpression' || callee.computed || nameOf(callee.object) !== 'Object' || nameOf(callee) !== 'assign') return
    const [first, ...rest] = node.arguments
    const target = unwrap(first)
    if (target?.type !== 'NewExpression' || nameOf(target.callee) !== 'Error') return
    for (const arg of rest) {
      const source = unwrap(arg)
      if (source?.type !== 'ObjectExpression') continue
      if (source.properties.some((p) => keyOf(p) === 'code' && /^[a-z_]+$/.test(plain(unwrap(p.value)) ?? ''))) add(node, 'coded')
    }
  },
}))

const propertyName = (property) => {
  const key = property.key
  if (property.computed) return plain(key)
  return key.type === 'Identifier' ? key.name : plain(key)
}

const callersOf = (name, methods, what, rule) => {
  const paths = methods.map((m) => m.split('.'))
  const bare = new Set(paths.filter((p) => p.length === 1).map((p) => p[0]))
  const nested = paths.filter((p) => p.length === 2)
  const listed = (last, holder) => bare.has(last) || nested.some(([h, l]) => l === last && h === holder)
  return guard(name, { caller: `{{callee}} reaches the call that deletes ${what} for good: ${rule}; a reference is listed with its reason in tooling/guard-exceptions.js` }, (context, add) => {
    const text = (n) => context.sourceCode.getText(n).replace(/\s+/g, '').replace(/\?\./g, '.')
    const sourceOf = (pattern) => {
      const parent = pattern.parent
      if (parent.type === 'VariableDeclarator') return nameOf(unwrap(parent.init))
      if (parent.type === 'AssignmentExpression') return nameOf(unwrap(parent.right))
      if (parent.type === 'Property' && parent.parent.type === 'ObjectPattern') return propertyName(parent)
      return null
    }
    return {
      MemberExpression(node) {
        const prop = nameOf(node)
        if (prop !== null && listed(prop, nameOf(node.object))) add(node, 'caller', { callee: `${text(node.object)}.${prop}` }, `${text(node.object)}.${prop}`)
      },
      'ObjectPattern > Property'(node) {
        const prop = propertyName(node)
        if (prop !== null && listed(prop, sourceOf(node.parent))) add(node, 'caller', { callee: `{${prop}}` }, `{${prop}}`)
      },
      'Literal, TemplateLiteral'(node) {
        const value = plain(node)
        if (value === null || !bare.has(value)) return
        const parent = node.parent
        if (parent.type === 'MemberExpression' && parent.property === node) return
        if (parent.key === node || parent.type === 'TSLiteralType') return
        add(node, 'caller', { callee: `'${value}'` }, `'${value}'`)
      },
    }
  })
}
const purgeCallers = callersOf('purge-callers', ['purgeSession', 'emptyTrash', 'purgeTrashedRuns', 'purgeKeptRuns'], 'sessions or app runs', 'only the person deletes for good, and only through the RPC (#204)')
const subagentPurgeCallers = callersOf('subagent-purge-callers', ['purgeSubagentSteps', 'subagentSteps.purge'], 'subagent steps', 'only the RPC handler and deleting all archived sessions do (#204)')

const importBoundary = guard('import-boundary', { import: "'{{specifier}}' is imported across a boundary: {{why}} (docs/architecture.md §2; dependency-cruiser enforces the same list)" }, (context, add) => {
  const options = context.options[0] ?? {}
  const forbidden = (options.forbidden ?? []).map((p) => new RegExp(p))
  const unless = (options.unless ?? []).map((p) => new RegExp(p))
  const check = (node, specifier) => {
    if (specifier === null) return
    if (forbidden.some((re) => re.test(specifier)) && !unless.some((re) => re.test(specifier))) add(node, 'import', { specifier, why: options.why ?? 'this layer may not reach it' })
  }
  return {
    ImportDeclaration: (node) => check(node, plain(node.source)),
    ExportNamedDeclaration: (node) => node.source && check(node, plain(node.source)),
    ExportAllDeclaration: (node) => check(node, plain(node.source)),
    ImportExpression: (node) => check(node, plain(node.source)),
    TSImportType: (node) => {
      const arg = node.source ?? node.argument
      check(node, plain(arg?.type === 'TSLiteralType' ? arg.literal : arg))
    },
    TSImportEqualsDeclaration: (node) => node.moduleReference.type === 'TSExternalModuleReference' && check(node, plain(node.moduleReference.expression)),
    CallExpression: (node) => node.callee.type === 'Identifier' && node.callee.name === 'require' && check(node, plain(node.arguments[0])),
  }
})

const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises'])
const HELD_CALLS = new Set(['rm', 'rmSync', 'rename', 'renameSync'])
const heldFiles = guard('held-files', { held: "'{{name}}' from node:fs refuses a file Windows holds for a moment: rename and remove through the Os (os.files, realOs().files), which tries again (os/held.ts, #2161)" }, (_context, add) => {
  const namespaces = new Set()
  const named = (n) => (n.type === 'Identifier' ? n.name : plain(n))
  return {
    ImportDeclaration(node) {
      if (!FS_MODULES.has(plain(node.source)) || node.importKind === 'type') return
      for (const s of node.specifiers) {
        if (s.type !== 'ImportSpecifier') namespaces.add(s.local.name)
        else if (s.importKind !== 'type' && HELD_CALLS.has(named(s.imported))) add(s, 'held', { name: named(s.imported) })
      }
    },
    MemberExpression(node) {
      const name = node.computed ? plain(node.property) : named(node.property)
      if (node.object.type === 'Identifier' && namespaces.has(node.object.name) && HELD_CALLS.has(name)) add(node, 'held', { name })
    },
  }
})

const PATH_RULES = new Set(['pathKey', 'samePath', 'isInside', 'expandHome'])
const TILDE = new Set(['~/', '~' + String.fromCharCode(92)])
const PARENT = new Set(['..', '../', '..' + String.fromCharCode(92)])
const isSep = (n) => (n?.type === 'Identifier' || n?.type === 'MemberExpression') && nameOf(n) === 'sep'
const endsInSep = (n) =>
  n?.type === 'BinaryExpression' ? isSep(n.right)
  : n?.type === 'TemplateLiteral' ? n.quasis.at(-1).value.cooked === '' && isSep(n.expressions.at(-1))
  : n?.type === 'ConditionalExpression' && (endsInSep(n.consequent) || endsInSep(n.alternate))
const onePathRule = guard('one-path-rule', { copy: "{{what}} is a copy of a path rule: use pathKey, samePath, isInside or expandHome from os/rules.ts, os.paths in the host, relativeInside in a plain Node script (#2160, #2953)" }, (_context, add) => {
  const exported = (node, name) => PATH_RULES.has(name) && add(node, 'copy', { what: `an exported '${name}'` })
  return {
    ExportNamedDeclaration(node) {
      const d = node.declaration
      if (d?.type === 'FunctionDeclaration' && d.id) exported(d.id, d.id.name)
      if (d?.type === 'VariableDeclaration') for (const v of d.declarations) if (v.id.type === 'Identifier') exported(v.id, v.id.name)
      for (const s of node.specifiers ?? []) if (s.exported.type === 'Identifier') exported(s, s.exported.name)
    },
    CallExpression(node) {
      if (node.callee.type !== 'MemberExpression' || nameOf(node.callee.property) !== 'startsWith') return
      const [start] = node.arguments
      if (TILDE.has(plain(start))) add(node, 'copy', { what: "startsWith('~/')" })
      if (PARENT.has(plain(start))) add(node, 'copy', { what: "startsWith('..')" })
      if (endsInSep(start)) add(node, 'copy', { what: 'startsWith(folder + sep)' })
    },
    Literal(node) {
      if (node.regex?.pattern.startsWith('^~')) add(node, 'copy', { what: `/${node.regex.pattern}/` })
    },
  }
})

const noToolNames = guard('no-tool-names', { tool: "the protocol names a tool ('{{text}}'): an adapter introduces itself, so a vendor is never written on the shelf both sides reach (#59)" }, (_context, add) => {
  const re = /\b(claude|codex)\b/i
  return {
    ...stringNodes((node, text) => {
      if (re.test(text)) add(node, 'tool', { text: text.length > 40 ? text.slice(0, 40) + '…' : text })
    }),
    Identifier(node) {
      if (re.test(node.name)) add(node, 'tool', { text: node.name })
    },
    PrivateIdentifier(node) {
      if (re.test(node.name)) add(node, 'tool', { text: '#' + node.name })
    },
    JSXIdentifier(node) {
      if (re.test(node.name)) add(node, 'tool', { text: node.name })
    },
  }
})

const isZero = (node) => node === undefined || (node.type === 'Literal' && node.value === 0)

function resolvesOnly(callback, resolve) {
  if (callback?.type === 'Identifier') return callback.name === resolve
  if (callback?.type !== 'ArrowFunctionExpression' && callback?.type !== 'FunctionExpression') return false
  const [only, more] = callback.body.type === 'BlockStatement' ? callback.body.body : [callback.body]
  const done = only?.type === 'ExpressionStatement' ? only.expression : only
  return more === undefined && done?.type === 'CallExpression' && nameOf(done.callee) === resolve
}

function isTimerPromise(timer) {
  let n = timer.parent
  if (n.type === 'AwaitExpression') return !isZero(timer.arguments[0])
  if (n.type === 'UnaryExpression') n = n.parent
  if (n.type === 'ExpressionStatement' && n.parent.type === 'BlockStatement' && n.parent.body.length === 1) n = n.parent.parent
  const made = n.parent?.type === 'NewExpression' && nameOf(n.parent.callee) === 'Promise' && n.parent.arguments[0] === n
  return made && n.params[0]?.type === 'Identifier' && resolvesOnly(timer.arguments[0], n.params[0].name) && !isZero(timer.arguments[1])
}

const noSleeps = guard('no-sleeps', { sleep: '{{what}} waits for time: wait for the event with eventually(), or say with quietFor() that nothing may happen (tooling/test-timing.ts; tests that wait on wall-clock time fail under load, #1498, #2953)' }, (context, add) => {
  const everyTimer = context.options[0]?.everyTimer === true
  return {
    CallExpression(node) {
      const name = nameOf(node.callee)
      if (name === 'setTimeout' && (everyTimer || isTimerPromise(node))) add(node, 'sleep', { what: 'setTimeout()' })
      if ((name === 'sleep' || name === 'delay') && !isZero(node.arguments[0])) add(node, 'sleep', { what: name + '()' })
      if (everyTimer && name?.startsWith('advanceTimers') && nameOf(node.callee.object) === 'vi') add(node, 'sleep', { what: 'vi.' + name })
    },
    Identifier(node) {
      if (node.name === 'waitForTimeout') add(node, 'sleep', { what: 'waitForTimeout' })
    },
    MemberExpression(node) {
      if (node.computed && plain(node.property) === 'waitForTimeout') add(node, 'sleep', { what: 'waitForTimeout' })
    },
  }
})

const STARTS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork'])
const HOST_MAIN = /(^|\/)agent-host\/src\/main\.ts$/
const oneTestHost = guard(
  'one-test-host',
  {
    process: 'a test starts the host by hand: use startHostProcess (tooling/host-process.test-helpers.ts), which reads its first line and ends it (#2953)',
    links: 'a test builds Links by hand: use hubSide (packages/agent-host/src/links/linked-pair.test-helpers.ts), which closes it (#2953)',
  },
  (context, add) => {
    const namesHost = (node) => {
      const text = plain(node)
      if (text !== null) return HOST_MAIN.test(text)
      if (node?.type === 'TemplateLiteral') return HOST_MAIN.test(node.quasis.at(-1).value.cooked)
      if (node?.type === 'ArrayExpression') return node.elements.some(namesHost)
      if (node?.type === 'SpreadElement') return namesHost(node.argument)
      if (node?.type === 'NewExpression' && nameOf(node.callee) === 'URL') return HOST_MAIN.test(posix.join(posix.dirname(relativeFile(context)), plain(node.arguments[0]) ?? ''))
      if (node?.type === 'CallExpression' && nameOf(node.callee) === 'fromSource' && node.arguments.length === 0) return true
      if (node?.type === 'CallExpression') return HOST_MAIN.test(node.arguments.map((a) => plain(a) ?? '').join('/')) || node.arguments.some(namesHost)
      return node?.type === 'Identifier' && namesHost(constInit(context.sourceCode, node)?.init)
    }
    return {
      CallExpression(node) {
        if (STARTS.has(nameOf(node.callee)) && node.arguments.some(namesHost)) add(node, 'process', {}, 'process')
      },
      NewExpression(node) {
        if (nameOf(node.callee) === 'Links') add(node, 'links', {}, 'links')
      },
    }
  },
)

const ASSISTANT_KIND_VALUES = new Set(['orchestrator'])
const isDestructuredKind = (sourceCode, id) => {
  const variable = variableOf(sourceCode, id)
  if (variable?.defs.length !== 1) return false
  const property = variable.defs[0].name.parent
  return property?.type === 'Property' && property.parent?.type === 'ObjectPattern' && !property.computed && keyOf(property) === 'kind'
}
const isKindRead = (sourceCode, node) => {
  const u = unwrap(node)
  const n = u?.type === 'ChainExpression' ? u.expression : u
  if (n?.type === 'Identifier') return isDestructuredKind(sourceCode, n)
  return n?.type === 'MemberExpression' && nameOf(n) === 'kind'
}
const isAssistantKindValue = (node) => {
  const n = unwrap(node)
  return ASSISTANT_KIND_VALUES.has(plain(n)) || (n?.type === 'Identifier' && n.name === 'ASSISTANT_KIND')
}
const assistantValueIn = (node) => {
  const n = unwrap(node)
  return n?.type === 'ArrayExpression' ? n.elements.find((e) => e && isAssistantKindValue(e)) : undefined
}
const valueName = (node) => plain(unwrap(node)) ?? 'ASSISTANT_KIND'

const assistantKind = guard('assistant-kind', { hand: "a session's kind is compared to {{value}} by hand: ask isAssistantKind(…) from @cc/protocol, which knows both of the Assistant's kind values (#2133)" }, (context, add) => {
  const kindRead = (node) => isKindRead(context.sourceCode, node)
  return {
    BinaryExpression(node) {
      if (!['===', '!==', '==', '!='].includes(node.operator)) return
      const [kind, value] = kindRead(node.left) ? [node.left, node.right] : [node.right, node.left]
      if (kindRead(kind) && isAssistantKindValue(value)) add(node, 'hand', { value: valueName(value) })
    },
    SwitchStatement(node) {
      if (!kindRead(node.discriminant)) return
      for (const c of node.cases) if (c.test && isAssistantKindValue(c.test)) add(c, 'hand', { value: valueName(c.test) })
    },
    CallExpression(node) {
      const callee = unwrap(node.callee)
      if (callee?.type !== 'MemberExpression' || node.arguments.length !== 1 || !kindRead(node.arguments[0])) return
      const method = nameOf(callee)
      const list = unwrap(callee.object)
      const found =
        method === 'includes' ? assistantValueIn(list)
        : method === 'has' && list?.type === 'NewExpression' && nameOf(list.callee) === 'Set' ? assistantValueIn(list.arguments[0])
        : undefined
      if (found) add(node, 'hand', { value: valueName(found) })
    },
    MemberExpression(node) {
      if (!node.computed || !kindRead(node.property)) return
      const object = unwrap(node.object)
      if (object?.type !== 'ObjectExpression') return
      const key = object.properties.find((p) => p.type === 'Property' && !p.computed && ASSISTANT_KIND_VALUES.has(keyOf(p)))
      if (key) add(node, 'hand', { value: keyOf(key) })
    },
  }
})

const RIGHTS_CLASSES = new Set(['everyday', 'asks', 'window', 'link', 'bridge'])
const RPC_METHODS = declaredRpcMethods()
const isFunction = (node) => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression'
const keyText = (property) => (property.computed ? plain(unwrap(property.key)) : keyOf(property))

const rpcDeclarations = guard(
  'rpc-declarations',
  {
    rights: "a method's rights are set in its declaration only: `declare(method, { rights, … })` (rpc/declare.ts)",
    judge: 'a conditional right names its judging function, written in transport/method-rights.ts',
    handler: "{{method}} is handled in its declaration only: `declare('{{method}}', { handler })` (rpc/declare.ts)",
  },
  (_context, add) => {
    const inDeclare = (node) => {
      for (let n = node.parent; n; n = n.parent) if (n.type === 'CallExpression' && nameOf(n.callee) === 'declare') return true
      return false
    }
    const rightsValue = (node) => {
      const value = unwrap(node)
      if (RIGHTS_CLASSES.has(plain(value) ?? '')) return null
      return value?.type === 'ObjectExpression' ? value.properties.find((p) => p.type === 'Property' && keyText(p) === 'asks') : undefined
    }
    const handler = (node, name, value) => {
      if (name === null || !RPC_METHODS.has(name)) return
      if (isFunction(unwrap(value))) add(node, 'handler', { method: name })
      else if (rightsValue(value) !== undefined) add(node, 'rights')
    }
    return {
      Property(node) {
        const key = keyText(node)
        handler(node, key, node.value)
        if (key !== 'rights') return
        const asks = rightsValue(node.value)
        if (asks === undefined) return
        if (!inDeclare(node)) add(node, 'rights')
        else if (asks && isFunction(unwrap(asks.value))) add(asks, 'judge')
      },
      CallExpression(node) {
        if (unwrap(node.callee)?.type === 'MemberExpression' && nameOf(node.callee) === 'set') handler(node, plain(unwrap(node.arguments[0])), node.arguments[1])
      },
      ArrayExpression(node) {
        if (node.elements.length === 2) handler(node, plain(unwrap(node.elements[0])), node.elements[1])
      },
      AssignmentExpression(node) {
        const left = unwrap(node.left)
        if (left?.type === 'MemberExpression' && left.computed) handler(node, plain(unwrap(left.property)), node.right)
      },
    }
  },
)

const oneCallToTheHost = guard('one-call-to-the-host', { call: "'{{method}}' is sent by hand: `hostCalls` gives every screen method its call from the protocol's table, `appViews` and `desktopFiles` hold the ones that do more (platform/src/web)" }, (_context, add) => ({
  CallExpression(node) {
    const method = plain(unwrap(node.arguments[0]))
    if (unwrap(node.callee)?.type === 'MemberExpression' && nameOf(node.callee) === 'call' && RPC_METHODS.has(method)) add(node, 'call', { method })
  },
}))

export const guards = {
  rules: {
    'no-hand-split': noHandSplit,
    'ui-no-os': uiNoOs,
    'ui-no-key-glyphs': uiNoKeyGlyphs,
    'ui-type-scale': uiTypeScale,
    'ui-radius-scale': uiRadiusScale,
    'hidden-children': hiddenChildren,
    'git-start': gitStart,
    'agent-start': agentStart,
    'repo-programs': repoPrograms,
    'timed-start': timedStart,
    'no-hand-coded-error': noHandCodedError,
    'purge-callers': purgeCallers,
    'subagent-purge-callers': subagentPurgeCallers,
    'import-boundary': importBoundary,
    'no-tool-names': noToolNames,
    'no-sleeps': noSleeps,
    'one-test-host': oneTestHost,
    'assistant-kind': assistantKind,
    'held-files': heldFiles,
    'one-path-rule': onePathRule,
    'rpc-declarations': rpcDeclarations,
    'one-call-to-the-host': oneCallToTheHost,
    'no-comments': noComments,
    ...tsRules,
    ...stdoutRules,
    ...nameRules,
  },
}

const TESTS = ['**/*.test.ts', '**/*.test-helpers.ts']
const UI = ['packages/ui/src/**/*.{ts,tsx}', 'apps/web/src/**/*.{ts,tsx}', 'apps/desktop/src/**/*.{ts,tsx}']
const HOST_SRC = 'packages/agent-host/src'
const TEST_CODE = ['**/*.test.{ts,tsx}', '**/*test-helpers.{ts,tsx}', 'e2e/**/*.{ts,tsx}']
export const guardConfigs = [
  { files: ['packages/*/src/**/*.{ts,tsx}'], ignores: ['**/*.test.{ts,tsx}'], rules: { 'guard/no-hand-split': 'error' } },
  { files: ['packages/ui/src/**/*.{ts,tsx}'], rules: { 'guard/ui-no-os': 'error' } },
  { files: ['packages/ui/src/**/*.{ts,tsx}'], ignores: ['**/*.test.{ts,tsx}'], rules: { 'guard/ui-no-key-glyphs': 'error' } },
  { files: UI, ignores: ['**/*.test.{ts,tsx}'], rules: { 'guard/ui-type-scale': 'error' } },
  { files: UI, ignores: ['**/*.test.{ts,tsx}', 'packages/ui/src/components/**', 'packages/ui/src/styles/**'], rules: { 'guard/ui-radius-scale': 'error' } },
  { files: [`${HOST_SRC}/**/*.{ts,mts,js,mjs,cjs}`], ignores: [...TESTS, '**/*.d.ts', '**/test-fixtures/**', '**/node_modules/**'], rules: { 'guard/hidden-children': 'error' } },
  { files: [`${HOST_SRC}/**/*.{ts,mts,js,mjs}`], ignores: TESTS, rules: { 'guard/git-start': 'error' } },
  { files: [`${HOST_SRC}/**/*.{ts,mts,js,mjs}`], ignores: [...TESTS, `${HOST_SRC}/dev-services/git-exec.ts`, `${HOST_SRC}/projects/workspace/project-files.ts`], rules: { 'guard/repo-programs': 'error' } },
  {
    files: [`${HOST_SRC}/**/*.{ts,mts,js,mjs}`],
    ignores: [...TESTS, `${HOST_SRC}/os/real.ts`, `${HOST_SRC}/os/kill-tree.ts`, `${HOST_SRC}/env-path.ts`, `${HOST_SRC}/tool-launch.ts`, `${HOST_SRC}/machines/remote-install.mjs`],
    rules: { 'guard/timed-start': 'error' },
  },
  {
    files: ['scripts/**/*.{ts,mts,js,mjs}', 'packages/*/scripts/**/*.{ts,mts,js,mjs}', '**/*.test.ts', '**/*.test-helpers.ts', 'tooling/**/*.{ts,mts,js,mjs}', 'e2e/**/*.ts'],
    rules: { 'guard/timed-start': ['error', { timed: false, sync: false }] },
  },
  {
    files: [`${HOST_SRC}/**/*.{ts,mts}`, 'scripts/**/*.{mjs,mts,ts}', 'packages/*/scripts/**/*.{mjs,mts,ts}', 'e2e/**/*.{ts,mts}', '.centralu/apps/project-board/**/*.mjs'],
    ignores: ['**/*.test.ts', `${HOST_SRC}/os/rules.ts`, 'scripts/relative-inside.mjs'],
    rules: { 'guard/one-path-rule': 'error' },
  },
  { files: [`${HOST_SRC}/**/*.{ts,mts}`], ignores: [...TESTS, `${HOST_SRC}/os/real.ts`], rules: { 'guard/held-files': 'error' } },
  { files: [`${HOST_SRC}/**/*.ts`], ignores: TESTS, rules: { 'guard/agent-start': 'error', 'guard/no-hand-coded-error': 'error', 'guard/purge-callers': 'error', 'guard/subagent-purge-callers': 'error', 'guard/rpc-declarations': 'error' } },
  { files: [`${HOST_SRC}/**/*.tsx`], ignores: ['**/*.test.tsx', '**/*.test-helpers.tsx'], rules: { 'guard/purge-callers': 'error', 'guard/subagent-purge-callers': 'error' } },
  { files: ['packages/platform/src/mock/*.ts'], ignores: ['**/*.test.ts'], rules: { 'guard/no-hand-coded-error': 'error' } },
  {
    files: ['packages/platform/src/**/*.ts'],
    ignores: ['**/*.test.ts', 'packages/platform/src/web/app-views.ts', 'packages/platform/src/web/desktop-files.ts'],
    rules: { 'guard/one-call-to-the-host': 'error' },
  },
  {
    files: MINIAPP_RUNTIME.map((folder) => `${folder}**/*.{ts,tsx}`),
    ignores: [`${MINIAPP_CONTRACT}{,.test}.ts`],
    rules: {
      'guard/import-boundary': [
        'error',
        {
          forbidden: ['(^|/)(sessions|adapters)(/|$)', '(^|/)dev-services/'],
          unless: ['(^|/)dev-services/(watch|path-guard|kill-tree|grouped-child|data-folder|image-bytes)\\.js$'],
          why: 'the external app runtime borrows only watch, path-guard, kill-tree, grouped-child, data-folder and image-bytes from dev-services; the store is reached through ExternalAppsDeps',
        },
      ],
    },
  },
  { files: ['packages/protocol/src/**/*.ts'], ignores: ['**/*.test.ts'], rules: { 'guard/no-tool-names': 'error' } },
  {
    files: [...UI, 'packages/platform/src/**/*.{ts,tsx}', 'packages/core/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.test-helpers.{ts,tsx}'],
    rules: {
      'guard/import-boundary': [
        'error',
        {
          forbidden: ['^@cc/protocol$', '(^|/)protocol/src/(?!client(\\.|$))'],
          why: "the UI's bundle takes the protocol through '@cc/protocol/client', which leaves out the schemas only the host reads; the whole of '@cc/protocol' puts them back (#1648)",
        },
      ],
    },
  },
  { files: TEST_CODE, ignores: ['e2e/perf-*.spec.ts'], rules: { 'guard/no-sleeps': 'error' } },
  { files: TEST_CODE, rules: { 'guard/one-test-host': 'error' } },
  { files: [`${HOST_SRC}/adapters/{acp,frames,grok}/*.test.ts`], rules: { 'guard/no-sleeps': ['error', { everyTimer: true }] } },
  { files: ['packages/*/src/**/*.{ts,tsx}', 'apps/web/src/**/*.{ts,tsx}'], ignores: ['**/*.test.{ts,tsx}', '**/*.test-helpers.{ts,tsx}'], rules: { 'guard/assistant-kind': 'error' } },
  {
    name: 'no code comments, apart from the app template a new app starts from: its comments teach the person and agent who edit it',
    files: ['**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    ignores: ['packages/agent-host/app-template/**'],
    rules: { 'guard/no-comments': 'error' },
  },
  ...tsConfigs,
  ...stdoutConfigs,
  ...nameConfigs,
].map((config) => ({ ...config, plugins: { guard: guards } }))

export default guards
