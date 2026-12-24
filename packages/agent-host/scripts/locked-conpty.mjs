import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { isMain } from '../../../scripts/is-main.mjs'

const require = createRequire(import.meta.url)
const packageFolder = (name) => dirname(require.resolve(`${name}/package.json`))

export function lockedConpty(platform = `${process.platform}-${process.arch}`) {
  return platform === 'win32-x64' ? join(packageFolder('node-pty-locked'), 'prebuilds', platform, 'conpty.node') : null
}

export const installedConpty = () => join(packageFolder('node-pty'), 'build/Release/conpty.node')

if (isMain(import.meta.url)) {
  const locked = lockedConpty()
  const at = installedConpty()
  if (locked && !(existsSync(at) && readFileSync(at).equals(readFileSync(locked)))) copyFileSync(locked, at)
}
