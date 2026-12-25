import type { AutoCompact, SessionInfo } from '@cc/protocol'
import type { SettingAccess } from '../../dev-services/store/settings.js'
import { asObj, filled, finite, tryParseJson } from '../../kernel/json-value.js'

export function autoCompactTokens(setting: AutoCompact, window: number | null): number | null {
  if (!setting.controlled || window === null || !Number.isFinite(window) || window <= 0) return null
  return Math.max(1, Math.round(window * setting.share))
}

export function autoCompactPlan(setting: AutoCompact, windows: ModelWindows, m: Pick<SessionInfo, 'tool' | 'model' | 'projectId'>): { controlled: boolean; share: number; tokens: number | null } {
  return { controlled: setting.controlled, share: setting.share, tokens: autoCompactTokens(setting, windows.of(m)) }
}

type Known = { window: number; resolved: string | null }

export class ModelWindows {
  private readonly known = new Map<string, Known | null>()

  constructor(private readonly settings: SettingAccess) {}

  private key(m: Pick<SessionInfo, 'tool' | 'model' | 'projectId'>): string {
    return `model_window:${m.tool}:${m.model ?? `default@${m.projectId ?? ''}`}`
  }

  shareWindow(m: Pick<SessionInfo, 'tool' | 'model' | 'projectId'>, read: { window: number; capped?: boolean; model?: string }): number {
    const { window } = read
    const resolved = read.model ?? null
    if (!Number.isFinite(window) || window <= 0) return window
    const key = this.key(m)
    const known = this.read(key)
    const same = known?.resolved === resolved
    if (read.capped) {
      if (known && same) return Math.max(known.window, window)
      if (known) this.write(key, null)
    } else if (!same || known?.window !== window) this.write(key, { window, resolved })
    return window
  }

  of(m: Pick<SessionInfo, 'tool' | 'model' | 'projectId'>): number | null {
    return this.read(this.key(m))?.window ?? null
  }

  private read(key: string): Known | null {
    if (this.known.has(key)) return this.known.get(key) ?? null
    const v = asObj(tryParseJson(this.settings.appSetting(key) ?? ''))
    const window = finite(v.window) ?? 0
    const maybeTheToolsLimit = filled(v.model) !== null
    const value = window > 0 && !maybeTheToolsLimit ? { window, resolved: filled(v.resolved) } : null
    this.known.set(key, value)
    return value
  }

  private write(key: string, value: Known | null): void {
    this.known.set(key, value)
    this.settings.setAppSetting(key, value === null ? '' : JSON.stringify(value))
  }
}
