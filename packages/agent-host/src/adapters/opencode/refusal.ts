const STREAM_ERROR = /message="stream error".* session\.id=(\S+) small=false .*error\.error="(?:AI_\w+: )?(.*?)"\s*$/

const NO_RETRY = /usage limit|quota|credits|billing/i

const LIFTS = /retry in|retry after|try again in|per.?minute|requests_per|\bRPM\b|\bTPM\b/i

export function openCodeRefusal(line: string, conversation: string): string | null {
  const found = STREAM_ERROR.exec(line)
  if (found?.[1] !== conversation || !found[2] || !NO_RETRY.test(found[2]) || LIFTS.test(found[2])) return null
  try {
    return String(JSON.parse(`"${found[2]}"`)).trim()
  } catch {
    return found[2].trim()
  }
}
