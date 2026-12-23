import { z } from 'zod'
import { errorMessage } from '@cc/protocol'
import { tryParseJson } from '../kernel/json-value.js'
import { notice } from '../kernel/notice.js'
import { hookText, type HookPart } from './hooks.js'
import type { SessionCore } from './session-core.js'

const PREFIX = 'miniapp_start_text:'

const Kept = z.object({ parts: z.array(z.object({ miniapp: z.string(), name: z.string(), text: z.string() })), off: z.array(z.string()) })
type Kept = z.infer<typeof Kept>

export type MiniappStartTextsHost = Pick<SessionCore, 'handles' | 'meta' | 'starting' | 'store'>

export class MiniappStartTexts {
  constructor(private readonly host: MiniappStartTextsHost) {}

  keep(sessionId: string, parts: HookPart[]): void {
    if (parts.length > 0) this.write(sessionId, { parts, off: [] })
  }

  textFor(sessionId: string): string {
    return hookText(this.read(sessionId).parts)
  }

  forget(sessionId: string): void {
    this.host.store.settings.deleteAppSetting(PREFIX + sessionId)
  }

  withdraw(miniapp: string, projects: readonly string[], offText: (name: string) => string): void {
    for (const key of this.host.store.settings.settingKeys(PREFIX)) {
      const sessionId = key.slice(PREFIX.length)
      const projectId = (this.host.meta.get(sessionId) ?? this.host.starting.get(sessionId))?.projectId
      if (!projectId || !projects.includes(projectId)) continue
      const kept = this.read(sessionId)
      const gone = kept.parts.find((p) => p.miniapp === miniapp)
      if (!gone) continue
      this.write(sessionId, { ...kept, parts: kept.parts.filter((p) => p !== gone) })
      this.tellOff(sessionId, offText(gone.name))
    }
  }

  takeOff(sessionId: string): string[] {
    const kept = this.read(sessionId)
    if (kept.off.length > 0) this.write(sessionId, { ...kept, off: [] })
    return kept.off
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
