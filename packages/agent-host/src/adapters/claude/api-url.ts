import { pathsOf } from '../../os.js'
import { isObj } from '../../kernel/json-value.js'
import { readSettingsText, type ReadText } from '../settings-text.js'
import { claudeConfigDir } from './lsp-plugins.js'


export async function claudeApiUrl(
  env: Record<string, string | undefined> = process.env,
  configDir: string = claudeConfigDir(env),
  read: ReadText = readSettingsText,
): Promise<string> {
  const fromSettings = await read(pathsOf().join(configDir, 'settings.json'))
    .then((text) => {
      const j: unknown = JSON.parse(text)
      const vars = isObj(j) && isObj(j.env) ? j.env : {}
      return typeof vars.ANTHROPIC_BASE_URL === 'string' ? vars.ANTHROPIC_BASE_URL : ''
    })
    .catch(() => '')
  return fromSettings || env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'
}
