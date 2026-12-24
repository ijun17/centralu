import { z } from 'zod'
import { errorMessage, parseAppKey } from '@cc/protocol'
import { tryParseJson } from '../kernel/json-value.js'
import { notice } from '../kernel/notice.js'
import { hookText, type HookPart } from './hooks.js'
import type { SessionCore } from './session-core.js'

const PREFIX = 'miniapp_start_text:'

const Kept = z.object({ parts: z.array(z.object({ miniapp: z.string(), name: z.string(), text: z.string(), mailed: z.boolean().optional() })), off: z.array(z.string()) })
type Kept = z.infer<typeof Kept>

type OffText = (name: string) => string

export type MiniappStartTextsHost = Pick<SessionCore, 'handles' | 'meta' | 'starting' | 'store'>

export class MiniappStartTexts {
  constructor(private readonly host: MiniappStartTextsHost) {}

  keep(sessionId: string, parts: HookPart[]): void {
    if (parts.length > 0) this.write(sessionId, { parts, off: [] })
  }

  mailed(sessionId: string, part: HookPart): void {
    const kept = this.read(sessionId)
    this.write(sessionId, { ...kept, parts: [...kept.parts, { ...part, mailed: true }] })
  }

  atLaunch(sessionId: string): string {
    this.take(sessionId, this.untrusted())
    return hookText(this.read(sessionId).parts.filter((p) => !p.mailed))
  }

  forget(sessionId: string): void {
    this.host.store.settings.deleteAppSetting(PREFIX + sessionId)
  }

  withdraw(miniapp: string, projects: readonly string[], offText: OffText): void {
    for (const sessionId of this.sessions()) {
      const projectId = (this.host.meta.get(sessionId) ?? this.host.starting.get(sessionId))?.projectId
      if (projectId && projects.includes(projectId)) this.takeBack(sessionId, (p) => p.miniapp === miniapp, offText)
    }
  }

  followTrust(offText: OffText): void {
    const takeBackUntrusted = () => {
      const untrusted = this.untrusted()
      for (const sessionId of this.sessions()) this.takeBack(sessionId, untrusted, offText)
    }
    takeBackUntrusted()
    this.host.store.projectRoots.onChanged(takeBackUntrusted)
  }

  takeOff(sessionId: string): string[] {
    const kept = this.read(sessionId)
    if (kept.off.length > 0) this.write(sessionId, { ...kept, off: [] })
    return kept.off
  }

  private sessions(): string[] {
    return this.host.store.settings.settingKeys(PREFIX).map((key) => key.slice(PREFIX.length))
  }

  private untrusted(): (part: HookPart) => boolean {
    const untrusted = new Set(this.host.store.projects.projectRoots().flatMap((p) => (p.trusted ? [] : [p.id])))
    return (part) => untrusted.has(parseAppKey(part.miniapp)?.projectId ?? '')
  }

  private takeBack(sessionId: string, goes: (part: HookPart) => boolean, offText: OffText): void {
    for (const { name } of this.take(sessionId, goes)) this.tellOff(sessionId, offText(name))
  }

  private take(sessionId: string, goes: (part: HookPart) => boolean): HookPart[] {
    const kept = this.read(sessionId)
    const gone = kept.parts.filter(goes)
    if (gone.length > 0) this.write(sessionId, { ...kept, parts: kept.parts.filter((p) => !gone.includes(p)) })
    return gone
  }

  private tellOff(sessionId: string, text: string): void {
    const owed = () => {
      const kept = this.read(sessionId)
      this.write(sessionId, { ...kept, off: [...kept.off, text] })
    }
    try {
      const took = this.host.handles.get(sessionId)?.nudge?.(notice(text)) ?? false
      if (took === false) owed()
      else if (took !== true) void took.then((ok) => (ok ? undefined : owed()), owed)
    } catch (e) {
      console.error(`[agent-host] ${sessionId.slice(0, 8)}: a mini app's off notice waits for the next input: ${errorMessage(e)}`)
      owed()
    }
  }

  private read(sessionId: string): Kept {
    const raw = this.host.store.settings.appSetting(PREFIX + sessionId)
    return Kept.safeParse(tryParseJson(raw ?? '')).data ?? { parts: [], off: [] }
  }

  private write(sessionId: string, kept: Kept): void {
    if (kept.parts.length + kept.off.length === 0) this.forget(sessionId)
    else this.host.store.settings.setAppSetting(PREFIX + sessionId, JSON.stringify(kept))
  }
}
