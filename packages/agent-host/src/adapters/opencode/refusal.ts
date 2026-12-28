import type { UsageWindow } from '@cc/protocol'
import { HOUR_MS } from '../../kernel/time-constants.js'
import type { AcpToolShape } from '../acp/profile.js'
import type { LimitsAnswer } from '../contract.js'
import { usageLimit, waitInWords } from '../usage-limit.js'
import { AUTH_ENTRIES } from './usage-contract.js'

const STREAM_ERROR = /message="stream error" providerID=(\S+) .*session\.id=(\S+) small=false .*error\.error="(?:AI_\w+: )?(.*?)"\s*$/

const NO_RETRY = /usage limit|quota|credits|billing/i

const LIFTS = /retry in|retry after|try again in|per.?minute|requests_per|\bRPM\b|\bTPM\b/i

const SPENT = /^(?!.*usage limit).*(?:credits|billing)/is

const READ_PROVIDERS: readonly string[] = Object.values(AUTH_ENTRIES)

export function openCodeRefusals(limits: () => Promise<LimitsAnswer>): NonNullable<AcpToolShape['refusalOf']> {
  return (line, conversation) => {
    const [, provider = '', session, logged] = STREAM_ERROR.exec(line) ?? []
    if (session !== conversation || !logged || !NO_RETRY.test(logged) || (LIFTS.test(logged) && (waitInWords(logged) ?? 0) < HOUR_MS)) return null
    const words = unescaped(logged).trim()
    const limit = usageLimit(words, SPENT.test(words))
    if (limit.resumeAt || limit.credits || !READ_PROVIDERS.includes(provider)) return { words, limit }
    return { words, limit, resetLater: async () => fullUntil((await limits()).providers?.find((p) => p.id === provider)?.windows) }
  }
}

const fullUntil = (windows: readonly UsageWindow[] = []): string | undefined =>
  windows.flatMap((w) => (w.percent >= 100 && w.resetsAt ? [w.resetsAt] : [])).sort().at(-1)

function unescaped(logged: string): string {
  try {
    return String(JSON.parse(`"${logged}"`))
  } catch {
    return logged
  }
}
