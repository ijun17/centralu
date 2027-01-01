import { tryParseJson } from '../kernel/json-value.js'

export type LaunchEnv = {
  underKeeper: boolean
  keeperSource: string | undefined
  startedByServe: boolean
  startedBy: 'app' | 'keeper' | 'serve' | null
  serveFrom: ServeFrom | null
  refusedServe: string | null
  token: string | undefined
  tokenOnStdin: boolean
  serveState: string | undefined
  mayTakeNextPort: boolean
  shellPath: string | undefined
}

type ServeFrom = { hub?: string; ssh?: string }

export const LAUNCH_VARIABLES = [
  'CC_KEEPER',
  'CC_HOST_SOURCE',
  'CC_SERVE',
  'CC_SERVE_FROM',
  'CC_STARTED_BY',
  'CC_REFUSED_SERVE',
  'CC_HOST_TOKEN',
  'CC_HOST_TOKEN_ON_STDIN',
  'CC_SERVE_STATE',
  'CC_SERVE_NEXT_PORT',
  'CC_SHELL_PATH',
  'CC_HOST_URL',
  'CC_HOST_CREDENTIAL',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'MallocSpaceEfficient',
] as const

const VERSION_RE = /^\d+\.\d+\.\d+[0-9A-Za-z.+-]{0,40}$/

const NAME_RE = /^[A-Za-z0-9._:-]{1,64}$/

function parseServeFrom(raw: string | undefined): ServeFrom | null {
  if (!raw) return null
  const v = tryParseJson(raw)
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const from: ServeFrom = {}
  if (typeof o.hub === 'string' && NAME_RE.test(o.hub)) from.hub = o.hub
  if (typeof o.ssh === 'string' && NAME_RE.test(o.ssh)) from.ssh = o.ssh
  return from.hub || from.ssh ? from : null
}

export function takeLaunchEnv(env: Record<string, string | undefined> = process.env): LaunchEnv {
  const launch: LaunchEnv = {
    underKeeper: env.CC_KEEPER === '1',
    keeperSource: env.CC_HOST_SOURCE,
    startedByServe: env.CC_SERVE === '1',
    startedBy: env.CC_KEEPER === '1' ? 'keeper' : env.CC_SERVE === '1' ? 'serve' : env.CC_STARTED_BY === 'app' ? 'app' : null,
    serveFrom: env.CC_SERVE === '1' ? parseServeFrom(env.CC_SERVE_FROM) : null,
    refusedServe: env.CC_REFUSED_SERVE !== undefined && VERSION_RE.test(env.CC_REFUSED_SERVE) ? env.CC_REFUSED_SERVE : null,
    token: env.CC_HOST_TOKEN,
    tokenOnStdin: env.CC_HOST_TOKEN_ON_STDIN === '1',
    serveState: env.CC_SERVE === '1' ? env.CC_SERVE_STATE || undefined : undefined,
    mayTakeNextPort: env.CC_SERVE === '1' && env.CC_SERVE_NEXT_PORT === '1',
    shellPath: env.CC_SHELL_PATH || undefined,
  }
  for (const name of LAUNCH_VARIABLES) delete env[name]
  return launch
}
