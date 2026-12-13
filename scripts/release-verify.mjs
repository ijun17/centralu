import { execFileSync } from 'node:child_process'

export function verifyThenStamp({ scripts, skipVerify, cwd, shell = false, stamp, env = process.env, platform = process.platform, exec = execFileSync }) {
  if (!skipVerify) {
    const unstamped = withoutVersion(env, platform)
    for (const script of scripts) exec('pnpm', [script], { cwd, stdio: 'inherit', encoding: 'utf8', shell, env: unstamped })
  }
  stamp()
}

export function withoutVersion(env, platform = process.platform) {
  const same = (k) => (platform === 'win32' ? k.toUpperCase() === 'CENTRALU_VERSION' : k === 'CENTRALU_VERSION')
  return Object.fromEntries(Object.entries(env).filter(([k]) => !same(k)))
}
