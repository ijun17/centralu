import { HOUR_MS } from '../../kernel/time-constants.js'
import type { Refusal } from '../acp/profile.js'
import { usageLimit, waitInWords } from '../usage-limit.js'

const STREAM_ERROR = /message="stream error".* session\.id=(\S+) small=false .*error\.error="(?:AI_\w+: )?(.*?)"\s*$/

const NO_RETRY = /usage limit|quota|credits|billing/i

const LIFTS = /retry in|retry after|try again in|per.?minute|requests_per|\bRPM\b|\bTPM\b/i

const SPENT = /^(?!.*usage limit).*(?:credits|billing)/is

export function openCodeRefusal(line: string, conversation: string): Refusal | null {
  const [, session, logged] = STREAM_ERROR.exec(line) ?? []
  if (session !== conversation || !logged || !NO_RETRY.test(logged) || (LIFTS.test(logged) && (waitInWords(logged) ?? 0) < HOUR_MS)) return null
  const words = unescaped(logged).trim()
  return { words, limit: usageLimit(words, SPENT.test(words)) }
}

function unescaped(logged: string): string {
  try {
    return String(JSON.parse(`"${logged}"`))
  } catch {
    return logged
  }
}
