import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { assemble, link, type AssembleDeps, type LinkDeps } from './assembly.js'
import type { Store } from './dev-services/store.js'
import { Drain } from './drain.js'
import { takeLaunchEnv } from './lifecycle/launch-env.js'
import type { FakeAdapter } from './sessions/manager.test-helpers.js'
import { wire as wireTerminal } from './terminal/index.js'
import { TEST_HOST_ENV } from './updates/updates.test-helpers.js'

export const hostDeps = (store: Store, dir: string, adapter: FakeAdapter): AssembleDeps => ({
  store,
  adapters: new Map([[adapter.tool, adapter]]),
  launch: takeLaunchEnv({}),
  build: 'test',
  token: 'token',
  port: 0,
  listening: () => undefined,
  events: () => {},
  screens: () => {},
  terminal: wireTerminal(),
  keeperOpts: {},
  env: TEST_HOST_ENV,
  dataRoot: dir,
  themesFolder: `${dir}/themes`,
  drain: new Drain(),
})

export const linkedAs = (over: Partial<LinkDeps> = {}): LinkDeps => ({
  selfName: () => 'here',
  stopHost: undefined,
  systemEnding: () => {},
  pathKnown: Promise.resolve(),
  hostToken: Promise.resolve({ elevated: null, logon: null }),
  ...over,
})

export function linkedHost(store: Store, dir: string, adapter: FakeAdapter, over: Partial<AssembleDeps>) {
  const deps = { ...hostDeps(store, dir, adapter), ...over }
  const host = assemble(deps)
  return { host, ...link(host, deps, linkedAs()) }
}

export const PROGRAMS_DOC = readFileSync(new URL('../../../docs/programs.md', import.meta.url), 'utf8')

export function startDocumentedProgram(dir: string, key: string, session: string) {
  const file = join(dir, 'program.mjs')
  writeFileSync(file, /```js\n([\s\S]*?)```/.exec(PROGRAMS_DOC)![1]!)
  const child = spawn(process.execPath, [file, session], { env: { ...process.env, CC_DATA_DIR: dir, CENTRALU_KEY: key }, stdio: 'pipe' })
  const said: string[] = []
  for (const out of [child.stdout, child.stderr]) createInterface({ input: out }).on('line', (line) => said.push(line))
  const ended = new Promise<number | null>((resolve) => child.once('exit', resolve))
  return { said, ended, type: (text: string) => child.stdin.write(`${text}\n`), end: () => (child.kill(), ended) }
}
