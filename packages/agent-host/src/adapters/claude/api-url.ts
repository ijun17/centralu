import { pathsOf } from '../../os.js'
import { isObj } from '../../kernel/json-value.js'
import { readSettingsText, type ReadText } from '../settings-text.js'
import { claudeConfigDir } from './lsp-plugins.js'

export async function settingsEnv(configDir: string, read: ReadText = readSettingsText): Promise<Record<string, unknown>> {
  try {
    const settings: unknown = JSON.parse(await read(pathsOf().join(configDir, 'settings.json')))
    return isObj(settings) && isObj(settings.env) ? settings.env : {}
  } catch {
    return {}
  }
}

export async function claudeApiUrl(
  env: Record<string, string | undefined> = process.env,
  configDir: string = claudeConfigDir(env),
  read: ReadText = readSettingsText,
): Promise<string> {
  const fromSettings = (await settingsEnv(configDir, read)).ANTHROPIC_BASE_URL
  return (typeof fromSettings === 'string' && fromSettings) || env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
}
