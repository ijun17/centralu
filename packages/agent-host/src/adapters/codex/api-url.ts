import { z } from 'zod'
import { pathsOf } from '../../os.js'
import { readSettingsText, type ReadText } from '../settings-text.js'
import { codexHome } from './home.js'

const BaseUrl = z.string().url().refine((u) => /^https?:\/\//i.test(u))

export async function codexApiUrl(
  env: Record<string, string | undefined> = process.env,
  home: string = codexHome(env),
  read: ReadText = readSettingsText,
): Promise<string> {
  const text = await read(pathsOf().join(home, 'config.toml')).catch(() => '')
  return chatgptBaseUrl(text) ?? (env.OPENAI_BASE_URL || 'https://chatgpt.com')
}

export function chatgptBaseUrl(toml: string): string | null {
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('[')) return null
    const m = /^chatgpt_base_url\s*=\s*"([^"\\]*)"\s*(?:#.*)?$/.exec(line)
    if (m) {
      const url = BaseUrl.safeParse(m[1])
      return url.success ? url.data : null
    }
  }
  return null
}
