import { z } from 'zod'
import { appKeyOf, displayName, errorMessage, oneLineText, type HookPoint } from '@cc/protocol'
import type { HookAnswer, HookGiven, HookPort, HookSession } from '../../sessions/port.js'
import { withTimeout } from '../../timing.js'
import { HOOK_LIMITS } from './hook-limits.js'
import { labeled, missedText, refusedText } from './hook-texts.js'
import type { HooksDeps } from './port.js'

type Hook = ReturnType<HooksDeps['miniapps']['hooksAt']>[number]

const Answered = z.object({ text: z.string().optional(), allow: z.boolean().optional(), reason: z.string().optional() })
type Answered = z.infer<typeof Answered>

const idOrder = (h: Hook): string => `${h.miniapp.appId}\n${appKeyOf(h.miniapp)}`
const byMiniappId = (a: Hook, b: Hook): number => {
  const [x, y] = [idOrder(a), idOrder(b)]
  return x < y ? -1 : x > y ? 1 : 0
}

const firstCharacters = (text: string, max: number): string => [...text].slice(0, max).join('')

export function fireWith({ miniapps, usedIn }: HooksDeps): HookPort {
  const ask = async <P extends HookPoint>(point: P, session: HookSession, given: HookGiven[P], hook: Hook): Promise<Answered | null> => {
    const { waitMs, gives } = HOOK_LIMITS[point]
    const abort = new AbortController()
    const args = { point, session, ...Object.fromEntries(gives.map((k) => [k, given[k]])) }
    const sessionId = session.id ?? ('askedBy' in given ? given.askedBy : null)
    try {
      const out = await withTimeout(miniapps.call(hook.miniapp, hook.tool, args, { kind: 'hook', sessionId }, { signal: abort.signal }), waitMs)
      if (out.status !== 'ok') throw new Error(out.error ?? out.status)
      return Answered.parse(out.result?.structuredContent)
    } catch (e) {
      abort.abort()
      console.error(`[mini apps] ${appKeyOf(hook.miniapp)} did not answer ${point}, going on without it: ${errorMessage(e)}`)
      return null
    }
  }

  return (point, session, given) => {
    const hooks = miniapps
      .hooksAt(point)
      .filter((h) => usedIn.isOnFor(h.miniapp, session.project))
      .sort(byMiniappId)
    if (hooks.length === 0) return null
    const { maxChars } = HOOK_LIMITS[point]
    const answers = hooks.map(async (h) => ({ miniapp: appKeyOf(h.miniapp), name: displayName(h.name), said: await ask(point, session, given, h) }))
    return Promise.all(answers).then((all): HookAnswer => {
      const refusal = 'by' in given && given.by === 'agent' ? all.find((a) => a.said?.allow === false) : undefined
      return {
        parts: all.flatMap(({ miniapp, name, said }) => {
          const text = firstCharacters(said?.text?.trim() ?? '', maxChars)
          return text ? [{ miniapp, name, text: labeled(name, text) }] : []
        }),
        refused: refusal ? refusedText(refusal.name, firstCharacters(oneLineText(refusal.said?.reason ?? ''), maxChars)) : null,
        missed: all.filter((a) => a.said === null).map((a) => missedText(a.name)),
      }
    })
  }
}
