import { z } from 'zod'
import { errnoCode, isMissing } from '../../os/errors.js'
import { LimitsFailure } from '../token-limits/failure.js'
import { AUTH_ENTRIES } from './usage-contract.js'

/** The fields read of an OAuth entry (1.19.4's `OAuth` class); the refresh token is never read */
export const OAUTH = z.object({
  type: z.literal('oauth'),
  access: z.string().min(1),
  expires: z.number().finite(),
  accountId: z.string().min(1).optional(),
  enterpriseUrl: z.string().optional(),
})

/** A long-lived GitHub OAuth token (measured: `refresh` the same, `expires` 0); `expires` in ms, 0 for none */
export type CopilotSignIn = { access: string; expires: number }

/** ChatGPT through OpenCode's own sign-in; `expires` in ms */
export type ChatGptSignIn = { access: string; expires: number; accountId?: string }

/** The sign-ins whose limits can be read. An entry of another type (an API key) or shape is not one of them */
export type OpenCodeSignIns = {
  openai?: ChatGptSignIn
  /** A GitHub Enterprise sign-in keeps no token here: it is for its own server, never for github.com */
  githubCopilot?: CopilotSignIn | EnterpriseCopilot
}

type EnterpriseCopilot = { enterprise: true }

export const isEnterpriseCopilot = (signIn: OpenCodeSignIns['githubCopilot']): signIn is EnterpriseCopilot =>
  signIn !== undefined && 'enterprise' in signIn

/**
 * OpenCode's sign-ins file (`usage-contract.ts` `OPENCODE_AUTH_FILE`), read for each request and never kept, written or refreshed
 * (docs/security-boundaries/credentials.md "OpenCode's sign-ins"). Each entry is checked alone, so one of another shape
 * leaves the others. No file is no sign-in; a file that cannot be read is the `no-token` kind, whose detail never holds
 * what was read
 */
export async function readOpenCodeSignIns(file: string, readText: (path: string) => Promise<string>): Promise<OpenCodeSignIns> {
  let text: string
  try {
    text = await readText(file)
  } catch (e) {
    if (isMissing(e)) return {}
    throw new LimitsFailure('no-token', `auth file ${errnoCode(e) ?? 'unreadable'}`)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new LimitsFailure('no-token', 'auth file is not JSON')
  }
  const entries = z.record(z.string(), z.unknown()).safeParse(json)
  if (!entries.success) throw new LimitsFailure('no-token', 'auth file is not an object')
  const oauth = (id: string) => OAUTH.safeParse(entries.data[id]).data
  const openai = oauth(AUTH_ENTRIES.openai)
  const copilot = oauth(AUTH_ENTRIES.githubCopilot)
  return {
    ...(openai ? { openai: { access: openai.access, expires: openai.expires, ...(openai.accountId ? { accountId: openai.accountId } : {}) } } : {}),
    ...(copilot ? { githubCopilot: copilot.enterpriseUrl ? { enterprise: true as const } : { access: copilot.access, expires: copilot.expires } } : {}),
  }
}
