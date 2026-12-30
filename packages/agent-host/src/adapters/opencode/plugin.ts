import { tryParseJson, isObj } from '../../kernel/json-value.js'
import { shippedPath } from '../../os.js'
import type { Os } from '../../os/port.js'

const pluginPath = (): string => shippedPath([new URL('./plugin', import.meta.url), new URL('./opencode-plugin', import.meta.url)], 'Centralu plugin for OpenCode not found')

export function configWithPlugin(env: Os['env']): Record<string, string> {
  const given = env.get('OPENCODE_CONFIG_CONTENT')
  const own = given ? tryParseJson(given) : {}
  if (!isObj(own)) return {}
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...own, plugins: [own.plugins ?? [], pluginPath()].flat() }) }
}
