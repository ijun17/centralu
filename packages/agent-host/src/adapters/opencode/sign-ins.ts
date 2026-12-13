import { z } from 'zod'
import { errnoCode, isMissing } from '../../os/errors.js'
import { LimitsFailure } from '../token-limits/failure.js'
import { AUTH_ENTRIES } from './usage-contract.js'

export const OAUTH = z.object({
  type: z.literal('oauth'),
  access: z.string().min(1),
  expires: z.number().finite(),
  accountId: z.string().min(1).optional(),
  enterpriseUrl: z.string().optional(),
})

export type CopilotSignIn = { access: string; expires: number }

export type ChatGptSignIn = { access: string; expires: number; accountId?: string }

export type OpenCodeSignIns = {
  openai?: ChatGptSignIn
  githubCopilot?: CopilotSignIn | EnterpriseCopilot
}

type EnterpriseCopilot = { enterprise: true }

export const isEnterpriseCopilot = (signIn: OpenCodeSignIns['githubCopilot']): signIn is EnterpriseCopilot =>
  signIn !== undefined && 'enterprise' in signIn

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
