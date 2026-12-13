import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { whichTool } from './env-path.js'
import { familyOf } from './os.js'
import {
  launchFor as rulesLaunchFor,
  nodeShimEntry as rulesNodeShimEntry,
  notOnPath as rulesNotOnPath,
  programFor,
  resolveCommand as rulesResolveCommand,
  type LaunchDeps,
  type ToolLaunch,
} from './os/rules.js'

export { shimTarget, type ToolLaunch } from './os/rules.js'

type Deps = {
  platform: NodeJS.Platform
  read: (path: string) => string
  exists: (path: string) => boolean
  node: string
  runJs?: (script: string) => string | null
}

export function rememberedRunJs(run: (script: string) => string | null, ttlMs: number, now: () => number = Date.now): (script: string) => string | null {
  const seen = new Map<string, { at: number; out: string }>()
  return (script) => {
    const hit = seen.get(script)
    if (hit && now() - hit.at < ttlMs) return hit.out
    const out = run(script)
    if (out !== null) seen.set(script, { at: now(), out })
    return out
  }
}

const runNodeScript = rememberedRunJs((script) => {
  try {
    return execFileSync(process.execPath, [script], { encoding: 'utf8', timeout: 10_000, windowsHide: true })
  } catch {
    return null
  }
}, 5 * 60_000)

const realDeps = (): Deps => ({
  platform: process.platform,
  read: (path) => readFileSync(path, 'utf8'),
  exists: existsSync,
  node: process.execPath,
  runJs: runNodeScript,
})

const ruleDeps = (deps: Deps): LaunchDeps => ({ ...deps, family: familyOf(deps.platform) })

export function launchFor(path: string, deps: Deps = realDeps()): ToolLaunch {
  return rulesLaunchFor(path, ruleDeps(deps))
}

export function nodeShimEntry(text: string, dir: string, deps: Pick<Deps, 'exists' | 'runJs'>): string | null {
  return rulesNodeShimEntry(text, dir, deps)
}

export function resolveCommand(
  command: string,
  env: Record<string, string | undefined> = process.env,
  deps: Deps = realDeps(),
  cwd?: string,
): ToolLaunch {
  return rulesResolveCommand(command, env, ruleDeps(deps), cwd)
}

export function programPath(
  name: string,
  platform: NodeJS.Platform = process.platform,
  find: (name: string, pathExt?: string) => string | null = (n, pathExt) => whichTool(n, pathExt ? { ...process.env, PATHEXT: pathExt } : process.env),
  launch: (path: string) => ToolLaunch = (p) => launchFor(p),
): string {
  const family = familyOf(platform)
  if (family !== 'windows') return name
  const known = programs.get(name)
  if (known) return known
  const { path, found } = programFor(name, family, find, launch, process.env)
  if (found) programs.set(name, path)
  return path
}

export function notOnPath(name: string, env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): string {
  return rulesNotOnPath(name, env, familyOf(platform))
}

export function toolCommand(
  name: string,
  platform: NodeJS.Platform = process.platform,
  find: (name: string) => string | null = (n) => whichTool(n),
): string {
  return find(name) ?? notOnPath(name, process.env, platform)
}

export function toolLaunch(name: string): ToolLaunch {
  return launchFor(toolCommand(name))
}

const programs = new Map<string, string>()

export function __forgetPrograms(): void {
  programs.clear()
}

export function toolExecutable(
  name: string,
  deps: Deps = realDeps(),
  env: Record<string, string | undefined> = process.env,
): string | null {
  const found = whichTool(name, env, deps.platform, deps.exists)
  if (!found) return null
  const launch = launchFor(found, deps)
  return launch.command === deps.node && launch.args.length === 1 ? launch.args[0]! : launch.command
}
