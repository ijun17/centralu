import { resolveSettings, filterEscalatingDefaultMode, type PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { homedir } from 'node:os'
import { centraluToolOfName, type Question } from '@cc/protocol'
import type { CreateSessionOpts } from '../contract.js'

export function parseQuestions(input: unknown): Question[] {
  const raw = (input as { questions?: unknown })?.questions
  if (!Array.isArray(raw)) return []
  const out: Question[] = []
  for (const q of raw) {
    const o = (q ?? {}) as Record<string, unknown>
    const opts = Array.isArray(o.options) ? o.options : []
    const options = opts
      .map((x) => {
        const t = (x ?? {}) as Record<string, unknown>
        return { label: String(t.label ?? ''), description: String(t.description ?? '') }
      })
      .filter((x) => x.label !== '')
    if (typeof o.question !== 'string' || options.length === 0) continue
    out.push({
      question: o.question,
      header: typeof o.header === 'string' ? o.header : '',
      options,
      multiSelect: o.multiSelect === true,
    })
  }
  return out
}

export function isCentraluToolName(toolName: string): boolean {
  return centraluToolOfName(toolName) !== null
}

export async function permissionOptionsFor(opts: CreateSessionOpts, userSettings: boolean): Promise<{ permissionMode: PermissionMode }> {
  if (opts.permissionPreset === 'auto') return { permissionMode: 'bypassPermissions' }
  if (opts.noSettingFiles) return { permissionMode: (userSettings ? await personsDefaultMode() : null) ?? 'default' }
  try {
    const resolved = await resolveSettings({ cwd: opts.cwd, ...settingSourcesFor(opts, userSettings) })
    const mode = filterEscalatingDefaultMode(resolved).permissions?.defaultMode
    if (typeof mode === 'string' && (PERMISSION_MODES as readonly string[]).includes(mode)) {
      return { permissionMode: mode as PermissionMode }
    }
  } catch {}
  return { permissionMode: 'default' }
}

const PERMISSION_MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto']

export async function personsDefaultMode(): Promise<PermissionMode | null> {
  try {
    const resolved = await resolveSettings({ cwd: homedir(), settingSources: ['user'] })
    const mode = resolved.effective.permissions?.defaultMode
    return typeof mode === 'string' && (PERMISSION_MODES as readonly string[]).includes(mode) ? (mode as PermissionMode) : null
  } catch {
    return null
  }
}

export function settingSourcesFor(opts: Pick<CreateSessionOpts, 'noSettingFiles' | 'projectTrusted'>, userSettings: boolean): Record<string, unknown> {
  if (opts.noSettingFiles) return { settingSources: [] }
  if (!userSettings) return { settingSources: opts.projectTrusted === true ? ['project', 'local'] : [] }
  if (opts.projectTrusted === true) return {}
  return { settingSources: ['user'] }
}
