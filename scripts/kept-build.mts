import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { sha256File } from './shell-bundle.mjs'

export type BuildOrigin = { commit: string; version: string; target: string }

const RELEASE = 'apps/desktop/src-tauri/target/release'
const HOST = 'apps/desktop/src-tauri/resources/host'
const ORIGIN = `${RELEASE}/build-origin.json`
export const KEPT_BUILD = `${RELEASE}/kept-build.tar.gz`

const tar = (root: string, args: string[]) => execFileSync('tar', args, { cwd: root, stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } })

export function keepBuild(root: string, built: string, origin: BuildOrigin): string {
  writeFileSync(join(root, ORIGIN), `${JSON.stringify(origin, null, 2)}\n`)
  tar(root, ['-czf', KEPT_BUILD, ORIGIN, HOST, relative(root, built).replaceAll('\\', '/')])
  return sha256File(join(root, KEPT_BUILD))
}

export function takeBuild(root: string, output: string, sha256: string, wanted: BuildOrigin): void {
  const actual = sha256File(join(root, KEPT_BUILD))
  if (actual !== sha256) throw new Error(`the kept build hashes to ${actual}, but the job that built it said ${sha256}: it was replaced after that`)
  tar(root, ['-xpzf', KEPT_BUILD, ORIGIN, HOST, output])
  const origin = JSON.parse(readFileSync(join(root, ORIGIN), 'utf8')) as BuildOrigin
  for (const key of ['commit', 'version', 'target'] as const) {
    if (origin[key] !== wanted[key]) throw new Error(`the kept build is of ${key} ${origin[key]}, not ${wanted[key]}`)
  }
  const host = (JSON.parse(readFileSync(join(root, HOST, 'bundle-info.json'), 'utf8')) as { commit: string }).commit
  if (!/^[0-9a-f]{7,40}$/.test(host) || !wanted.commit.startsWith(host)) throw new Error(`the kept build's host was bundled at ${host}, not at ${wanted.commit}`)
}
