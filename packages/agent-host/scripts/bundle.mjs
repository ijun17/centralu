import { build } from 'esbuild'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, rmSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONPTY_FILES } from '../../../scripts/conpty-files.mjs'
import { buildId } from './build-id.mjs'
import { bundleOutFolder } from './bundle-out.mjs'
import { bundleHostScript, bundleInfoText } from './bundle-host.mjs'
import { lockedConpty } from './locked-conpty.mjs'

const require = createRequire(import.meta.url)
const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const OUT = process.env.CC_BUNDLE_OUT ? bundleOutFolder(process.env.CC_BUNDLE_OUT, ROOT) : join(ROOT, 'apps/desktop/src-tauri/resources/host')

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

const BUILD_ID = buildId(ROOT)

await bundleHostScript({ root: ROOT, outfile: join(OUT, 'main.mjs'), buildId: BUILD_ID })

cpSync(join(ROOT, 'packages/protocol/src/schema/schema.sql'), join(OUT, 'schema.sql'))
for (const file of ['pty-broker.mjs', 'shell-exit.mjs']) cpSync(join(ROOT, 'packages/agent-host/src/terminal', file), join(OUT, file))
cpSync(join(ROOT, 'docs/own-agents.md'), join(OUT, 'own-agents.md'))
cpSync(join(ROOT, 'packages/agent-host/src/os/sqlite-worker.mjs'), join(OUT, 'sqlite-worker.mjs'))
cpSync(join(ROOT, 'packages/agent-host/src/adapters/opencode/plugin'), join(OUT, 'opencode-plugin'), { recursive: true })
await build({
  entryPoints: [join(ROOT, 'packages/agent-host/src/adapters/codex/centralu-bridge.mjs')],
  outfile: join(OUT, 'codex-centralu-bridge.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['bufferutil', 'utf-8-validate'],
  banner: {
    js: "import { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);",
  },
  logLevel: 'warning',
})
{
  const keep = ['PATH', 'SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP']
  const env = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]))
  const r = spawnSync(process.execPath, [join(OUT, 'codex-centralu-bridge.mjs')], {
    cwd: OUT,
    env,
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (!/are required/.test(r.stderr ?? '')) {
    throw new Error(`the bundled Codex bridge does not start on its own:\n${r.stderr}`)
  }
}
execFileSync(process.execPath, [join(ROOT, 'packages/agent-host/scripts/build-app-runtime.mjs'), '--check'], { stdio: 'inherit' })
cpSync(join(ROOT, 'packages/agent-host/app-template'), join(OUT, 'app-template'), { recursive: true })

const pkgJson = require.resolve('better-sqlite3/package.json')
const src = dirname(pkgJson)
const dest = join(OUT, 'node_modules/better-sqlite3')
mkdirSync(dest, { recursive: true })
for (const entry of ['package.json', 'lib']) {
  cpSync(join(src, entry), join(dest, entry), { recursive: true })
}
const prebuild = `${process.platform}-${process.arch}.node`
const prebuildSrc = join(src, 'prebuilds', prebuild)
if (!existsSync(prebuildSrc)) {
  throw new Error(`no prebuild for this platform: ${prebuild} — a source build is required`)
}
mkdirSync(join(dest, 'prebuilds'), { recursive: true })
cpSync(prebuildSrc, join(dest, 'prebuilds', prebuild))

mkdirSync(join(dest, 'build/Release'), { recursive: true })
cpSync(prebuildSrc, join(dest, 'build/Release/better_sqlite3.node'))

const ptyPkg = require.resolve('node-pty/package.json')
const ptySrc = dirname(ptyPkg)
const ptyDest = join(OUT, 'node_modules/node-pty')
mkdirSync(ptyDest, { recursive: true })
for (const entry of ['package.json', 'lib']) {
  cpSync(join(ptySrc, entry), join(ptyDest, entry), { recursive: true })
}
const ptyPlatform = `${process.platform}-${process.arch}`
const ptyNativeDir = [join('prebuilds', ptyPlatform), join('build', 'Release')].find((rel) =>
  existsSync(join(ptySrc, rel, 'pty.node')),
)
if (!ptyNativeDir) {
  throw new Error(
    `could not find the node-pty native module (${ptyPlatform}).\n` +
      `looked in: prebuilds/${ptyPlatform}/pty.node, build/Release/pty.node\n` +
      'the source build may not have run — check whether node-pty is listed in allowBuilds in pnpm-workspace.yaml.',
  )
}
mkdirSync(join(ptyDest, ptyNativeDir), { recursive: true })
for (const file of ['pty.node', 'spawn-helper', 'conpty.node', 'conpty_console_list.node', 'conpty']) {
  const from = join(ptySrc, ptyNativeDir, file)
  if (existsSync(from)) cpSync(from, join(ptyDest, ptyNativeDir, file), { recursive: true })
}
const locked = lockedConpty()
if (locked) cpSync(locked, join(ptyDest, ptyNativeDir, 'conpty.node'))
if (process.platform === 'win32') {
  const missing = CONPTY_FILES.filter((f) => !existsSync(join(ptyDest, ptyNativeDir, f)))
  if (missing.length > 0) throw new Error(`node-pty's ${missing.join(', ')} missing from ${join(ptySrc, ptyNativeDir)}: the packaged terminals would not start`)
}

const helper = join(ptyDest, ptyNativeDir, 'spawn-helper')
if (existsSync(helper)) {
  chmodSync(helper, 0o755)
  const mode = statSync(helper).mode
  if (!(mode & 0o111)) {
    throw new Error(`spawn-helper has no execute permission: ${helper} — the terminal will not come up`)
  }
}

writeFileSync(join(OUT, 'bundle-info.json'), bundleInfoText({ root: ROOT, buildId: BUILD_ID }))

cpSync(join(ROOT, 'packaging/remote-runtime.json'), join(OUT, 'remote-runtime.json'))
cpSync(join(ROOT, 'packages/agent-host/src/machines/remote-install.mjs'), join(OUT, 'remote-install.mjs'))
cpSync(join(ROOT, 'packaging/npm/centralu/package.json'), join(OUT, 'centralu-package.json'))

const size = readFileSync(join(OUT, 'main.mjs')).length
console.log(
  `[bundle] main.mjs ${(size / 1024).toFixed(0)}KB + better-sqlite3(${prebuild}) + node-pty(${ptyNativeDir}) → ${OUT}`,
)
