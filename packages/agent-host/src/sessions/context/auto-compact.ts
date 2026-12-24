import type { AutoCompact, SessionInfo } from '@cc/protocol'
import type { SettingAccess } from '../../dev-services/store/settings.js'
import { tryParseJson } from '../../kernel/json-value.js'

export function autoCompactTokens(setting: AutoCompact, window: number | null): number | null {
  if (!setting.controlled || window === null || !Number.isFinite(window) || window <= 0) return null
  return Math.max(1, Math.round(window * setting.share))
}

export function autoCompactPlan(setting: AutoCompact, windows: ModelWindows, m: Pick<SessionInfo, 'tool' | 'model' | 'projectId'>): { controlled: boolean; share: number; tokens: number | null } {
  return { controlled: setting.controlled, share: setting.share, tokens: autoCompactTokens(setting, windows.of(m)) }
}

type Known = { window: number; model: string | null }

export class ModelWindows {
  private readonly known = new Map<string, Known | null>()
  private readonly ceilings = new Map<string, number>()

  constructor(private readonly settings: SettingAccess) {}

  private key(m: Pick<SessionInfo, 'tool' | 'model' | 'projectId'>): string {
    return `model_window:${m.tool}:${m.model ?? `default@${m.projectId ?? ''}`}`
  }

  started(sessionId: string, ceiling: number | null): void {
    if (ceiling === null) this.ceilings.delete(sessionId)
    else this.ceilings.set(sessionId, ceiling)
  }

  forget(sessionId: string): void {
    this.ceilings.delete(sessionId)
  }

  note(m: Pick<SessionInfo, 'id' | 'tool' | 'model' | 'projectId'>, window: number, resolved?: string): void {
    if (!Number.isFinite(window) || window <= 0) return
    const key = this.key(m)
    const known = this.read(key)
    const ceiling = this.ceilings.get(m.id)
    if (ceiling !== undefined && window >= ceiling) {
      if (known && resolved !== undefined && known.model === resolved) return
      this.write(key, null)
      return
    }
    if (known && known.window === window && known.model === (resolved ?? null)) return
    this.write(key, { window, model: resolved ?? null })
  }

  shareWindow(m: Pick<SessionInfo, 'id' | 'tool' | 'model' | 'projectId'>, reported: number): { window: number; capped: boolean } {
    const ceiling = this.ceilings.get(m.id)
    if (ceiling === undefined || reported < ceiling) return { window: reported, capped: false }
    const known = this.of(m)
    return known === null ? { window: reported, capped: true } : { window: Math.max(known, reported), capped: false }
  }

  of(m: Pick<SessionInfo, 'tool' | 'model' | 'projectId'>): number | null {
    return this.read(this.key(m))?.window ?? null
  }

  private read(key: string): Known | null {
    if (this.known.has(key)) return this.known.get(key) ?? null
    const raw = this.settings.appSetting(key)
    let value: Known | null = null
    if (raw !== null) {
      const v = tryParseJson(raw)
      if (typeof v === 'object' && v !== null && 'window' in v && typeof v.window === 'number' && v.window > 0) {
        value = { window: v.window, model: 'model' in v && typeof v.model === 'string' ? v.model : null }
      }
    }
    this.known.set(key, value)
    return value
  }

  private write(key: string, value: Known | null): void {
    this.known.set(key, value)
    this.settings.setAppSetting(key, value === null ? '' : JSON.stringify(value))
  }
}
