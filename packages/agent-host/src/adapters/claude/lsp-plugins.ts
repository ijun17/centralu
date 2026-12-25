import { resolveSettings, type SettingSource } from '@anthropic-ai/claude-agent-sdk'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isObj } from '../../kernel/json-value.js'

export const KNOWN_LSP_PLUGINS: readonly string[] = ['typescript-lsp@claude-plugins-official']

export function claudeConfigDir(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  return (env.CLAUDE_CONFIG_DIR ?? join(home, '.claude')).normalize('NFC')
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return undefined
  }
}


const declares = (manifest: unknown): boolean =>
  isObj(manifest) && (isObj(manifest.lspServers) ? Object.keys(manifest.lspServers).length > 0 : typeof manifest.lspServers === 'string')

export async function declaresLspServers(id: string, configDir: string): Promise<boolean> {
  const at = id.lastIndexOf('@')
  if (at <= 0) return false
  const name = id.slice(0, at)
  const marketplace = id.slice(at + 1)
  const installed = await readJson(join(configDir, 'plugins', 'installed_plugins.json'))
  const entries = isObj(installed) && isObj(installed.plugins) ? installed.plugins[id] : undefined
  for (const entry of Array.isArray(entries) ? entries : []) {
    const path = isObj(entry) && typeof entry.installPath === 'string' ? entry.installPath : null
    if (!path) continue
    if (declares(await readJson(join(path, '.claude-plugin', 'plugin.json')))) return true
    try {
      await access(join(path, '.lsp.json'))
      return true
    } catch {}
  }
  const known = await readJson(join(configDir, 'plugins', 'known_marketplaces.json'))
  const place = isObj(known) && isObj(known[marketplace]) ? known[marketplace].installLocation : undefined
  if (typeof place !== 'string') return false
  const listing = await readJson(join(place, '.claude-plugin', 'marketplace.json'))
  const plugins = isObj(listing) && Array.isArray(listing.plugins) ? listing.plugins : []
  return plugins.some((p) => isObj(p) && p.name === name && declares(p))
}

export function enabledPluginIds(enabled: unknown): string[] {
  if (!isObj(enabled)) return []
  return Object.entries(enabled)
    .filter(([, v]) => v !== false && v !== null && v !== undefined)
    .map(([id]) => id)
}

export async function lspPluginsOff(enabled: unknown, configDir: string = claudeConfigDir()): Promise<Record<string, false>> {
  const off: Record<string, false> = {}
  for (const id of KNOWN_LSP_PLUGINS) off[id] = false
  for (const id of enabledPluginIds(enabled)) {
    if (!(id in off) && (await declaresLspServers(id, configDir).catch(() => false))) off[id] = false
  }
  return off
}

export async function noCodeIntelligenceSettings(cwd: string, sources: { settingSources?: SettingSource[] }): Promise<{ enabledPlugins: Record<string, false> }> {
  let enabled: unknown
  try {
    enabled = (await resolveSettings({ cwd, ...sources })).effective.enabledPlugins
  } catch {}
  return { enabledPlugins: await lspPluginsOff(enabled) }
}
