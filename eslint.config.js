import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import boundaries from 'eslint-plugin-boundaries'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import { IGNORES } from './tooling/eslint-ignores.js'
import platformChecks from './tooling/eslint-platform-checks.js'
import agentAdapterChecks from './tooling/eslint-agent-adapter-checks.js'
import { PLATFORM_MODULES } from './tooling/os-layer.js'
import { HOST, MODULES } from './tooling/modules.js'

/**
 * The files the type-aware rules read: what the root tsconfig.json compiles. A file outside it has no
 * type information to give (the root scripts/*.mts, the Vite and Vitest configs, plain JavaScript).
 */
export const TYPED_FILES = [
  'packages/*/src/**/*.{ts,tsx}',
  'packages/*/scripts/**/*.mts',
  'apps/*/src/**/*.{ts,tsx}',
  'e2e/**/*.{ts,tsx,mts}',
  'tooling/**/*.ts',
]
export const TEST_FILES = ['**/*.test.{ts,tsx}', '**/*test-helpers.ts', 'e2e/**/*']

/** The layer rules originate in docs/architecture.md §2. This is the machine-enforced version. */
export default tseslint.config(
  // What no pass reads is tooling/eslint-ignores.js; the .cjs files only the guard pass does
  { ignores: [...IGNORES, '**/*.cjs'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    name: 'no comment configures a rule: an exception is a named block here or a line of tooling/guard-exceptions.js',
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
    languageOptions: { parserOptions: { ecmaVersion: 2023, sourceType: 'module' } },
    rules: {
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true, 'ts-check': true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  { name: 'an empty catch ignores on purpose, and with no comments it is the whole of what it says', rules: { 'no-empty': ['error', { allowEmptyCatch: true }] } },
  /*
   * Type-aware rules (#1339).
   *
   * A Claude session crashed after `/compact` because the adapter read the SDK's messages as
   * `Record<string, unknown>` and asserted `as Json[]` on a field the SDK types as
   * `string | ContentBlockParam[]`. The compiler would have refused the `.filter` that crashed; the
   * assertion switched it off. These rules see types: an `any` flowing out of `JSON.parse` or a
   * catch, an assertion that narrows instead of checking, a promise nobody awaits.
   *
   * What predates them is listed per file and rule in tooling/lint-allowlist/, one list per
   * package, and `pnpm lint` (tooling/lint.ts) lets a file hold up to its listed count. So `eslint`
   * run by itself, or an editor, also shows those old findings. Adding lines is not the way past a
   * finding: tooling/type-aware-lint.test.ts refuses any line new or higher than main's (a renamed
   * file's own lines aside), and an eslint-disable of these rules.
   */
  {
    name: 'type-aware rules (#1339): an any out of JSON.parse or a catch, an assertion that narrows, a promise nobody awaits; findings older than them are listed in tooling/lint-allowlist/; require-await is off, as a port with no await still rightly returns a promise',
    files: TYPED_FILES,
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      // Asks that an `async` function contain an `await`. A port implemented without one (the mock
      // platform: 183 of them) is still right to return a promise, and dropping `async` turns a
      // rejection into a synchronous throw: not a type question.
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    name: 'shipped code checks a value instead of asserting its type: no object literal as T, no narrowing assertion, no x!',
    files: TYPED_FILES,
    ignores: TEST_FILES,
    rules: {
      // `{ ... } as T` skips the excess and missing property checks a `: T` annotation makes
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'as', objectLiteralTypeAssertions: 'never' }],
      // An assertion that narrows (`unknown` or `any` to a type, a union to one member) is a claim
      // nothing checks. Data from outside the process goes through a zod schema or a narrowing
      // guard instead.
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
      // `x!` is the same claim about `undefined`
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
  {
    name: 'tests may use any, so what follows from it is not reported; expect(mock.method) reads a method without calling it on purpose',
    files: TEST_FILES,
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  /*
   * The hooks rule.
   *
   * "A hook after an early return" was committed **twice** (ProjectBlock, Body). Both were
   * runtime crashes that only fired the moment the condition was met, so neither type checking
   * nor tests caught them, and the second one turned the screen blank the instant the grid was
   * opened.
   *
   * Writing "hooks go first" in a comment does not stop a third one.
   */
  {
    name: 'a hook after an early return blanked the screen twice; a missing dependency is a warning, and useLoad is checked as an effect',
    files: ['packages/ui/**/*.tsx', 'packages/ui/**/*.ts', 'apps/**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      // A missing dependency shows up as "occasionally does not update", which is hard to
      // trace back to a cause — left as a warning. `useLoad` takes its dependencies the way an
      // effect does (app/useLoad.ts), so they are checked the same way.
      'react-hooks/exhaustive-deps': ['warn', { additionalHooks: '^useLoad$' }],
    },
  },
  {
    name: "hooks that forward their caller's dependency list, which the caller's own check reads (additionalHooks)",
    files: ['packages/ui/src/app/useLoad.ts', 'packages/ui/src/app/useWhileVisible.ts', 'packages/ui/src/features/session/chat-stream/useEdgeFade.ts'],
    rules: { 'react-hooks/exhaustive-deps': 'off' },
  },
  {
    name: 'live tools are keyed by setup states: an install progress reading must not make a new list, which readers re-ask capabilities for',
    files: ['packages/ui/src/features/tools/useToolSetup.ts'],
    rules: { 'react-hooks/exhaustive-deps': 'off' },
  },
  {
    plugins: { boundaries },
    settings: {
      'boundaries/include': ['packages/**/*', 'apps/**/*'],
      // The contract test runs the platform against a real host, so it imports both
      'boundaries/ignore': ['packages/platform/src/platform.contract.test.ts'],
      // The plugin reads only `import` by default: `export * from` and `import()` cross a layer the same
      'boundaries/dependency-nodes': ['import', 'export', 'dynamic-import'],
      // What an import resolves to is tooling/eslint-import-resolver-cc (#1847); a workspace package, so the plugin finds it by name
      'import/resolver': { cc: {} },
      'boundaries/elements': [
        { type: 'protocol', mode: 'full', pattern: 'packages/protocol/src/**/*' },
        { type: 'common', mode: 'full', pattern: 'packages/common/src/**/*' },
        { type: 'core', mode: 'full', pattern: 'packages/core/src/**/*' },
        { type: 'ports', mode: 'full', pattern: 'packages/platform/src/ports/**/*' },
        // Listed before `platform-impl`: the first element a file matches is its type
        { type: 'platform-mock', mode: 'full', pattern: 'packages/platform/src/mock/**/*' },
        // The platform's own helpers, beside its ports, web, mock and tauri folders 
        // Listed before `platform-shared`. A test of the platform may run any of its implementations
        { type: 'platform-test', mode: 'full', pattern: 'packages/platform/src/*.test.ts' },
        { type: 'platform-shared', mode: 'full', pattern: 'packages/platform/src/*.ts' },
        { type: 'platform-impl', mode: 'full', pattern: 'packages/platform/src/(web|tauri)/**/*' },
        // Listed before `ui`: the first element a file matches is its type. Tests take the mock platform (docs/platform-abstraction.md §6)
        { type: 'ui-test', mode: 'full', pattern: 'packages/ui/src/**/*.test.{ts,tsx}' },
        // A component's entry in the design gallery: it takes the gallery's entry format, which the product never does
        { type: 'ui-gallery', mode: 'full', pattern: 'packages/ui/src/**/*.gallery.tsx' },
        { type: 'ui', mode: 'full', pattern: 'packages/ui/src/**/*' },
        { type: 'agent-host', mode: 'full', pattern: 'packages/agent-host/src/**/*' },
        // The dev-only design gallery (/design.html), listed before `app`: it draws the components' entries
        { type: 'design-gallery', mode: 'full', pattern: 'apps/web/src/design/**/*' },
        { type: 'app', mode: 'full', pattern: 'apps/**/*' },
      ],
    },
    rules: {
      'boundaries/element-types': [
        'error',
        {
          default: 'disallow',
          rules: [
            { from: 'protocol', allow: ['protocol'] },
            { from: 'common', allow: ['common'] },
            { from: 'core', allow: ['core', 'common', 'protocol'] },
            { from: 'ports', allow: ['ports', 'protocol'] },
            { from: 'platform-test', allow: ['platform-test', 'platform-shared', 'platform-impl', 'platform-mock', 'ports', 'common', 'protocol'] },
            { from: 'platform-shared', allow: ['platform-shared', 'ports', 'common', 'protocol'] },
            { from: 'platform-impl', allow: ['platform-impl', 'platform-shared', 'ports', 'common', 'protocol'] },
            { from: 'platform-mock', allow: ['platform-mock', 'platform-shared', 'ports', 'common', 'protocol'] },
            { from: 'ui-test', allow: ['ui-test', 'ui', 'core', 'common', 'ports', 'platform-mock', 'protocol'] },
            { from: 'ui', allow: ['ui', 'core', 'common', 'ports', 'protocol'] },
            { from: 'agent-host', allow: ['agent-host', 'common', 'protocol'] },
            { from: 'app', allow: ['app', 'ui', 'core', 'common', 'ports', 'platform-impl', 'platform-mock', 'protocol'] },
            { from: 'ui-gallery', allow: ['ui', 'design-gallery', 'core', 'common', 'ports', 'protocol'] },
            { from: 'design-gallery', allow: ['design-gallery', 'ui-gallery', 'ui', 'core', 'common', 'ports', 'platform-mock', 'protocol'] },
          ],
        },
      ],
    },
  },
  // core: a pure domain — no IO, no React. common is pure too: the helpers both sides of the process run.
  {
    files: ['packages/core/**/*.ts', 'packages/common/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['react', 'react-dom', 'zustand'], message: 'core is a pure domain — no UI libraries' },
            { group: ['node:*', 'fs', 'path', 'ws', 'better-sqlite3'], message: 'core does no IO (docs/architecture.md §2)' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'core does no IO' },
        { name: 'WebSocket', message: 'core does no IO' },
        { name: 'window', message: 'core touches no DOM' },
        { name: 'document', message: 'core touches no DOM' },
      ],
    },
  },
  // ui: knows only ports — no implementations, no direct IO (docs/platform-abstraction.md §6).
  {
    files: ['packages/ui/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@tauri-apps/*'], message: 'only used from platform/tauri' },
            { group: ['@cc/platform/web', '@cc/platform/mock', '**/platform/src/web/**', '**/platform/src/mock/**'], message: 'ui takes only ports — implementations are injected at the apps entry point' },
            { group: ['ws', 'node:*'], message: 'ui does not use Node APIs' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'no direct network calls from ui — go through a port' },
        { name: 'WebSocket', message: 'no direct WS use from ui — go through a port' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='WebSocket']", message: 'no direct WS use from ui — go through a port' },
        { selector: "CallExpression[callee.name='fetch']", message: 'no fetch from ui — go through a port' },
        { selector: "MemberExpression[object.name='window'][property.name='fetch']", message: 'no fetch from ui — go through a port' },
      ],
    },
  },
  {
    name: 'ui tests run on the mock platform (docs/platform-abstraction.md §6)',
    files: ['packages/ui/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@tauri-apps/*'], message: 'only used from platform/tauri' },
            { group: ['@cc/platform/web', '**/platform/src/web/**'], message: 'ui tests take the mock platform, never the web one' },
            { group: ['ws', 'node:*'], message: 'ui does not use Node APIs' },
          ],
        },
      ],
    },
  },
  /*
   * A host module's index.ts is its front door (docs/architecture.md §2): it names its port's types, wire() and the RPC methods it
   * declares (`DECLARATIONS`, which rpc.ts gathers), nothing else. `export *` would pass every inner file through the door, and
   * the module rules with it.
   */
  {
    files: MODULES.filter((m) => m.home && !m.open).map((m) => `${HOST}${m.home}index.ts`),
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'ExportAllDeclaration', message: "A module's index.ts names what it exports: its port's types and wire()" },
        { selector: 'ExportDefaultDeclaration', message: "A module's index.ts exports its port's types and wire() only" },
        { selector: "ExportNamedDeclaration > *.declaration:not(FunctionDeclaration[id.name='wire'])", message: "A module's index.ts exports its port's types and wire() only: a type goes in port.ts" },
        { selector: "ExportNamedDeclaration[exportKind='value'] > ExportSpecifier[exportKind='value']:not([exported.name='wire']):not([exported.name='DECLARATIONS'])", message: "A module's index.ts exports its port's types, wire() and DECLARATIONS only" },
        { selector: "ExportNamedDeclaration[source.value!='./port.js'] > ExportSpecifier[exportKind='type']", message: "A module's index.ts passes on its port's types (from './port.js') only" },
        { selector: "ExportNamedDeclaration[exportKind='type'][source.value!='./port.js']", message: "A module's index.ts passes on its port's types (from './port.js') only" },
      ],
    },
  },
  /*
   * The assembly only calls wire (docs/architecture.md §2): each step of its functions is a const a call makes, a call, or the
   * return, with no logic of its own; what a function handed to a module does is that module's. Its size is the old
   * session-manager split's budget (§6.3): 300 lines
   */
  {
    files: [`${HOST}src/assembly.ts`],
    rules: {
      'max-lines': ['error', { max: 300, skipBlankLines: false, skipComments: false }],
      'no-restricted-syntax': [
        'error',
        { selector: 'Program > :not(ImportDeclaration, ExportNamedDeclaration)', message: 'The assembly holds its exported wiring functions and types only' },
        { selector: 'Program > ExportNamedDeclaration > VariableDeclaration', message: 'The assembly holds its exported wiring functions and types only' },
        { selector: 'Program > ExportNamedDeclaration > FunctionDeclaration > BlockStatement > :not(VariableDeclaration[kind="const"], ExpressionStatement, ReturnStatement)', message: 'The assembly only calls wire: each step is a const, a call or the return' },
        { selector: 'Program > ExportNamedDeclaration > FunctionDeclaration > BlockStatement > ExpressionStatement[expression.type!="CallExpression"]', message: 'The assembly only calls wire: a step that is not a const is a call' },
        { selector: 'NewExpression:not(ArrowFunctionExpression NewExpression)', message: 'The assembly makes nothing itself: a module wire makes it' },
        { selector: ':matches(AssignmentExpression, UpdateExpression):not(ArrowFunctionExpression *)', message: 'The assembly sets nothing: a value made later goes through a `later` cell (kernel/later.ts)' },
        { selector: "CallExpression[callee.object.name='Object'][callee.property.name=/^(assign|defineProperty|defineProperties)$/]", message: 'The assembly sets nothing: a value made later goes through a `later` cell (kernel/later.ts)' },
      ],
    },
  },
  /*
   * The board app reads the time only through its clock (.centralu/apps/project-board/clock.mjs, the review of #1627):
   * a stepped test run moves that clock, and a time read anywhere else would be the system's.
   */
  {
    files: ['.centralu/apps/project-board/**/*.mjs'],
    ignores: ['.centralu/apps/project-board/clock.mjs'],
    rules: {
      'no-restricted-properties': ['error', { object: 'Date', property: 'now', message: "Read the time through the app's clock (clock.mjs `now`, or `systemNow` for the lease)" }],
      'no-restricted-syntax': [
        'error',
        { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: "Read the time through the app's clock: `new Date(now())` (clock.mjs)" },
        { selector: "CallExpression[callee.name='Date'][arguments.length=0]", message: "Read the time through the app's clock: `new Date(now()).toString()` (clock.mjs)" },
        // The same clock under another name: `const D = Date; D.now()`, `const { now } = Date`, `globalThis.Date.now()`
        { selector: "VariableDeclarator[init.type='Identifier'][init.name='Date']", message: "Do not keep `Date` under another name: read the time through the app's clock (clock.mjs)" },
        { selector: "AssignmentExpression[right.type='Identifier'][right.name='Date']", message: "Do not keep `Date` under another name: read the time through the app's clock (clock.mjs)" },
        { selector: "MemberExpression[object.name='globalThis'][property.name='Date']", message: "Read the time through the app's clock (clock.mjs), not `globalThis.Date`" },
      ],
    },
  },
  // Node process code: Node globals are allowed.
  {
    files: [
      'packages/agent-host/**/*.{ts,mts,mjs}',
      'tooling/**/*.{ts,js}',
      'e2e/**/*.ts',
      '*.config.{ts,js}',
      // Packaging tools: the npm launcher and release scripts are Node processes too.
      'packaging/**/*.mjs',
      'scripts/**/*.{mts,mjs}',
      // Scripts that GitHub Actions workflows run.
      '.github/scripts/**/*.mjs',
      // Project apps' servers (docs/apps/README.md) and their Node CLI helpers.
      '.centralu/apps/*/*.mjs',
      '.centralu/apps/*/bin/*.mjs',
      'docs/spikes/**/*.mjs',
    ],
    languageOptions: { globals: { ...globals.node, WebSocket: 'readonly' } },
  },
  { files: ['**/*.mjs'], rules: { 'no-empty': 'off', '@typescript-eslint/no-unused-expressions': 'off' } },
  // agent-host: shares only protocol and common (core/ui/platform live on the other side of the process).
  {
    name: 'the host shares only protocol and common, and logs to stderr: stdout carries only the start handshake (HO1), and an app started from Finder has no stdout at all',
    files: ['packages/agent-host/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@cc/core', '@cc/ui', '@cc/platform/*'], message: 'agent-host shares only protocol and common (docs/architecture.md §2)' },
            { group: ['react', 'react-dom'], message: 'agent-host is a Node process — no browser code' },
          ],
        },
      ],
      /*
       * The host logs to stderr, never stdout.
       *
       * `teeStderrToFile` is what puts host output into `~/.centralu/host.log`, and it
       * only intercepts stderr. A `.app` launched from Finder has no stdout destination
       * at all, so `console.log` in this package is not a quieter log — it is a line that
       * reaches nobody, in production only, while working perfectly in the terminal.
       * That already happened once: the v21 migration announced itself with `console.log`
       * and rewrote 349,825 rows into 57,709 leaving no trace it had run.
       *
       * stdout is not merely unused here — it is *reserved* for the handshake the supervisor parses
       * for the port and auth token, written only through lifecycle/start.ts (HO1, guard/host-stdout), which is also
       * why the tee must never be widened to include stdout: that would copy the token into a
       * plaintext file.
       */
      'no-console': ['error', { allow: ['error', 'warn'] }],
    },
  },
  {
    files: ['packages/agent-host/**/*.test.ts', 'packages/agent-host/scripts/**'],
    rules: { 'no-console': 'off' },
  },
  {
    name: "the host's dev scripts read its raw frames and the API's raw JSON",
    files: ['packages/agent-host/scripts/host-client.d.mts', 'packages/agent-host/scripts/measure-tools/host.mts', 'packages/agent-host/scripts/measure-tools/recorder.mts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  { name: 'tests read free-form JSON', files: ['**/*.test.{ts,tsx}', 'e2e/**/*'], rules: { '@typescript-eslint/no-explicit-any': 'off' } },
  {
    name: 'test helpers hand the tests free-form JSON and state each test types for itself',
    files: ['tooling/fake-gh.test-helpers.ts', 'tooling/launcher-serve.test-helpers.ts', 'tooling/project-board-contribute.test-helpers.ts', 'tooling/project-board-queue.test-helpers.ts', 'tooling/project-board-release.test-helpers.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    name: 'a stand-in CLI stream that never yields: the test reads only its options or verdict',
    files: ['packages/agent-host/src/adapters/claude/{claude-sdk-fake.test-helpers,lsp-plugins.test,project-trust.test,reserved-mcp-name.test}.ts'],
    rules: { 'require-yield': 'off' },
  },
  { name: 'Playwright reads which fixtures a function uses from its first parameter', files: ['e2e/**/*'], rules: { 'no-empty-pattern': ['error', { allowObjectPatternsAsParameters: true }] } },
  /*
   * Which OS this is gets asked only in a platform module (tooling/eslint-platform-checks.js). The
   * shipped code is checked: the packages, the apps and the npm launcher. Tests skip cases by OS,
   * and build and release scripts are about one platform's artifacts, so neither is.
   */
  {
    files: ['packages/*/src/**/*.{ts,tsx,mts,mjs}', 'apps/*/src/**/*.{ts,tsx}', 'packaging/**/*.mjs'],
    ignores: ['**/*.test.{ts,tsx}', '**/*test-helpers.ts', ...PLATFORM_MODULES],
    plugins: { local: platformChecks },
    rules: { 'local/platform-checks': 'error' },
  },
  /*
   * The OS is touched only in the OS layer (tooling/eslint-platform-checks.js `os-imports`, #1599). The rule itself
   * knows which files it checks and which may touch the OS (tooling/os-layer.js), so that the Windows job's test
   * selection (tooling/os-tests.ts) asks the same question; here it is only given every file.
   */
  {
    files: ['**/*.{ts,tsx,mts,mjs,js}'],
    plugins: { local: platformChecks },
    rules: { 'local/os-imports': 'error' },
  },
  {
    files: ['packages/*/src/**/*.{ts,tsx,mts,mjs}', 'apps/*/src/**/*.{ts,tsx,mts,mjs}', 'packaging/**/*.mjs'],
    name: 'CLI names stay in adapters; the mock platform depicts named CLIs on purpose',
    ignores: ['**/*.test.{ts,tsx,mts,mjs}', '**/*test-helpers.ts', 'packages/agent-host/src/adapters/**', 'packages/platform/src/mock/demo.ts', 'packages/platform/src/mock/tools.ts'],
    plugins: { agent: agentAdapterChecks },
    rules: { 'agent/agent-adapter-checks': 'error' },
  },
  // The guard/*, test-env/* and test-limits/* rules are not here: tooling/eslint-guard-pass.js is their own pass, which no comment can configure
)
