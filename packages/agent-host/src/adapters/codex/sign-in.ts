import { z } from 'zod'
import { errorMessage, type ToolSignInWay } from '@cc/protocol'
import { jsonObject, str } from '../../kernel/json-value.js'
import { realOs } from '../../os/real.js'
import { toolCommand } from '../../tool-launch.js'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { SetupFailure } from '../core/setup-failure.js'
import { httpsPage, type SignInRunner } from '../core/sign-in.js'
import { withCodexClient } from './short-lived.js'

export const CODEX_PAGE_HOST = 'auth.openai.com'

export const CODEX_SIGN_IN_WAYS = [
  { id: 'chatgpt', label: 'ChatGPT', needs: 'browser' },
  { id: 'chatgpt-code', label: 'ChatGPT with a code', needs: 'code' },
  { id: 'api-key', label: 'API key…', needs: 'key' },
] as const satisfies readonly ToolSignInWay[]

const Browser = z.looseObject({ authUrl: z.string() }).catch({ authUrl: '' })
const Device = z.looseObject({ verificationUrl: z.string(), userCode: z.string().min(1) }).catch({ verificationUrl: '', userCode: '' })
const Completed = z.looseObject({ success: z.boolean(), error: z.string().nullish() })

export function codexSignIn(deps: { openUrl: (url: string) => void; spawn?: (spec: AgentSpawnSpec) => AgentProcess }): SignInRunner {
  return async (way, { signal, show, key }) => {
    let completed: (params: unknown) => void = () => {}
    const answer = new Promise<unknown>((resolve) => (completed = resolve))
    await withCodexClient(
      {
        cwd: realOs().env.home,
        command: toolCommand('codex'),
        quiet: true,
        endedBy: signal,
        onNotification: (n) => {
          if (n.method === 'account/login/completed') completed(n.params)
        },
        ...(deps.spawn ? { spawn: deps.spawn } : {}),
      },
      async (client) => {
        const start = async (params: { type: string; apiKey?: string }) => {
          const started = await client.request('account/login/start', params).catch((err: unknown) => {
            throw new Error(reasonCodexGave(errorMessage(err)))
          })
          signal.throwIfAborted()
          return started
        }
        if (way === 'chatgpt') deps.openUrl(ownPage(Browser.parse(await start({ type: 'chatgpt' })).authUrl))
        else if (way === 'chatgpt-code') {
          const device = Device.parse(await start({ type: 'chatgptDeviceCode' }))
          show({ url: ownPage(device.verificationUrl), code: device.userCode })
        } else await start({ type: 'apiKey', ...(key === undefined ? {} : { apiKey: key }) })
        const { data } = Completed.safeParse(await answer)
        if (!data?.success) throw new Error(data?.error || 'Codex did not finish the sign-in')
      },
    )
  }
}

function ownPage(raw: string): string {
  const page = httpsPage(raw, (host) => host === CODEX_PAGE_HOST)
  if (!page) throw new SetupFailure('failed', 'Codex gave no page to sign in on')
  return page.toString()
}

const reasonCodexGave = (said: string): string => str(jsonObject(said).message) || said
