import { z } from 'zod'
import type { ToolSignInWay } from '@cc/protocol'
import type { Os } from '../../os/port.js'
import { realOs } from '../../os/real.js'
import { withTimeout } from '../../timing.js'
import type { ToolLaunch } from '../../tool-launch.js'
import { httpsPage, type SignInRunner } from '../core/sign-in.js'
import { START_MS, withOpenCodeServer } from './server.js'

export const OPENCODE_SIGN_IN_WAYS = [
  { id: 'openai', label: 'ChatGPT', needs: 'code' },
  { id: 'github-copilot', label: 'GitHub Copilot', needs: 'code' },
  { id: 'xai', label: 'SuperGrok', needs: 'code' },
] as const satisfies readonly ToolSignInWay[]

type Provider = { methodID: string; host: string; answer?: Record<string, string> }

const PROVIDERS: Partial<Record<string, Provider>> = {
  openai: { methodID: 'chatgpt-headless', host: 'auth.openai.com' },
  'github-copilot': { methodID: 'device', host: 'github.com', answer: { deploymentType: 'github.com' } },
  xai: { methodID: 'device', host: 'accounts.x.ai' },
}

export const OPENCODE_PAGE_HOSTS = Object.values(PROVIDERS).flatMap((provider) => (provider ? [provider.host] : []))

const Offered = z.object({ data: z.array(z.object({ id: z.string(), methods: z.array(z.object({ id: z.string().optional() })) })) }).catch({ data: [] })
const Started = z.object({ data: z.object({ attemptID: z.string(), url: z.string(), instructions: z.string() }) }).catch({ data: { attemptID: '', url: '', instructions: '' } })
const Attempt = z.object({ data: z.object({ status: z.string(), message: z.string().optional() }) }).transform((answer) => answer.data).catch({ status: '' })

export function openCodeSignIn(label: string, launch: () => ToolLaunch | null, os: Pick<Os, 'env' | 'clock'> = realOs()): SignInRunner {
  return async (id, { signal, show }) => {
    const found = launch()
    const provider = PROVIDERS[id]
    if (!found || !provider) throw new Error(`${label} could not be found`)
    const { methodID, host, answer } = provider
    const use: Parameters<typeof withOpenCodeServer>[3] = async ({ ask, until }) => {
      const offered = until('/api/integration', (listed) => Offered.parse(listed).data.some((i) => i.id === id && i.methods.some((m) => m.id === methodID)) || null)
      await withTimeout(offered, START_MS, () => `this version of ${label} does not offer it with a code`)
      const connect = `/api/integration/${id}/connect/oauth`
      const { data: started } = Started.parse(await ask('POST', connect, { methodID, ...(answer ? { answer } : {}) }))
      const page = httpsPage(started.url, (named) => named === host)
      const code = /code:\s*([A-Z0-9][A-Z0-9-]*)\s*$/i.exec(started.instructions)?.[1]
      if (!page || !code) throw new Error(`${label} gave no code to sign in with`)
      show({ url: page.toString(), code })
      const end = await until(`${connect}/${started.attemptID}`, (asked) => {
        const attempt = Attempt.parse(asked)
        return attempt.status === 'pending' ? null : attempt
      })
      if (end.status !== 'complete') throw new Error(end.message || `${label} did not finish the sign-in`)
    }
    await withOpenCodeServer(label, found, os, use, signal)
  }
}
