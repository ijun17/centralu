import { pathsOf } from '../../os.js'
import { isObj } from '../../kernel/json-value.js'
import { readSettingsText, type ReadText } from '../settings-text.js'
import { claudeConfigDir } from './lsp-plugins.js'

export async function settingsEnv(configDir: string, read: ReadText = readSettingsText): Promise<Record<string, unknown>> {
  const text = await read(pathsOf().join(configDir, 'settings.json'))
  const settings: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
  return isObj(settings) && isObj(settings.env) ? settings.env : {}
}

export async function claudeApiUrl(
  env: Record<string, string | undefined> = process.env,
  configDir: string = claudeConfigDir(env),
  read: ReadText = readSettingsText,
): Promise<string> {
  const fromSettings = (await settingsEnv(configDir, read).catch((): Record<string, unknown> => ({}))).ANTHROPIC_BASE_URL
  return (typeof fromSettings === 'string' && fromSettings) || env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
}
