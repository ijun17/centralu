import { z } from 'zod'
import { errorMessage } from '@cc/protocol'
import { tryParseJson } from '../kernel/json-value.js'
import type { HookLate, LateText, MiniappHookPort } from './hooks.js'
import type { MiniappStartTexts } from './miniapp-start-texts.js'
import type { SessionCore } from './session-core.js'

const PREFIX = 'miniapp_late_text:'

const Waiting = z.object({
  project: z.string().nullable(),
  hadInput: z.boolean(),
  miniapps: z.array(z.object({ miniapp: z.string(), name: z.string(), said: z.object({ text: z.string(), adds: z.boolean() }).optional() })),
})
type Waiting = z.infer<typeof Waiting>

export type MiniappLateTextsHost = Pick<SessionCore, 'meta' | 'store'> & { readonly hookOn: MiniappHookPort['isOn'] }

export type MiniappLateTextsOwn = {
  readonly startTexts: Pick<MiniappStartTexts, 'mailed'>
  notice(sessionId: string, text: string, dedupeKey: string): boolean
  linkedChild(sessionId: string): object | undefined
}

export class MiniappLateTexts {
  constructor(
    private readonly host: MiniappLateTextsHost,
    private readonly own: MiniappLateTextsOwn,
  ) {}

  wait(sessionId: string, late: readonly HookLate[], at: Pick<Waiting, 'project' | 'hadInput'>): void {
    if (late.length === 0) return
    this.write(sessionId, { ...at, miniapps: late.map(({ miniapp, name }) => ({ miniapp, name })) })
    for (const { miniapp, answer } of late) void answer.then((said) => this.heard(sessionId, miniapp, said)).catch((e: unknown) => this.failed(sessionId, e))
  }

  hadInput(sessionId: string): void {
    const waiting = this.read(sessionId)
    if (!waiting || waiting.hadInput) return
    this.mail(sessionId, { ...waiting, hadInput: true })
  }

  goOnAfterRestart(unreachedText: (name: string) => string): void {
    for (const key of this.host.store.settings.settingKeys(PREFIX)) {
      const sessionId = key.slice(PREFIX.length)
      const waiting = this.read(sessionId)
      if (waiting) this.mail(sessionId, { ...waiting, miniapps: waiting.miniapps.map((m) => ({ ...m, said: m.said ?? { text: unreachedText(m.name), adds: false } })) })
    }
  }

  forget(sessionId: string): void {
    this.host.store.settings.deleteAppSetting(PREFIX + sessionId)
  }

  private heard(sessionId: string, miniapp: string, said: LateText | null): void {
    const waiting = this.read(sessionId)
    if (!waiting) return
    this.mail(sessionId, { ...waiting, miniapps: waiting.miniapps.flatMap((m) => (m.miniapp !== miniapp ? [m] : said ? [{ ...m, said }] : [])) })
  }

  private mail(sessionId: string, waiting: Waiting): void {
    if (waiting.hadInput && !this.host.meta.has(sessionId) && !this.own.linkedChild(sessionId)) return this.forget(sessionId)
    const left = waiting.hadInput ? waiting.miniapps.filter((m) => !m.said || !this.settled(sessionId, waiting.project, { ...m, said: m.said })) : waiting.miniapps
    this.write(sessionId, { ...waiting, miniapps: left })
  }

  private settled(sessionId: string, project: string | null, { miniapp, name, said }: { miniapp: string; name: string; said: LateText }): boolean {
    if (!this.host.hookOn('session.start', miniapp, project)) return true
    if (!this.own.notice(sessionId, said.text, `miniapp-late:${sessionId}:${miniapp}`)) return false
    if (said.adds && this.host.meta.has(sessionId)) this.own.startTexts.mailed(sessionId, { miniapp, name, text: said.text })
    return true
  }

  private failed(sessionId: string, e: unknown): void {
    console.error(`[agent-host] ${sessionId.slice(0, 8)}: a late mini app's text could not be passed on: ${errorMessage(e)}`)
  }

  private read(sessionId: string): Waiting | null {
    return Waiting.safeParse(tryParseJson(this.host.store.settings.appSetting(PREFIX + sessionId) ?? '')).data ?? null
  }

  private write(sessionId: string, waiting: Waiting): void {
    if (waiting.miniapps.length === 0) this.forget(sessionId)
    else this.host.store.settings.setAppSetting(PREFIX + sessionId, JSON.stringify(waiting))
  }
}
