import type { ToolSetup } from '@cc/protocol'
import { CODEX_PAGE_HOST } from './codex/sign-in.js'
import { httpsPage } from './core/sign-in.js'
import { GROK_PAGE_HOST } from './grok/sign-in.js'
import { OPENCODE_PAGE_HOSTS } from './opencode/sign-in.js'

const PAGE_HOSTS: ReadonlyMap<unknown, readonly string[]> = new Map([
  ['codex', [CODEX_PAGE_HOST]],
  ['grok', [GROK_PAGE_HOST]],
  ['opencode', OPENCODE_PAGE_HOSTS],
])

export function namesOwnPage(tool: unknown, waiting: Partial<Record<keyof NonNullable<ToolSetup['waiting']>, unknown>>): boolean {
  return typeof waiting.url === 'string' && httpsPage(waiting.url, (host) => PAGE_HOSTS.get(tool)?.includes(host) ?? false) !== null
}
