import { APP_SERVER_PREFIX, RESERVED_NAME_PREFIX, appServerName } from './app-id.js'
import type { ToolSummary } from './entities/sessions.js'
import { sentenceStart } from './plain-line.js'

export function mcpNameParts(name: string): { server: string; tool: string } | null {
  const m = /^mcp__([^_]+(?:_(?!_)[^_]*)*)__(.+)$/.exec(name)
  const [, server, tool] = m ?? []
  return server !== undefined && tool !== undefined ? { server, tool } : null
}

export function centraluToolOfName(name: string): string | null {
  const parts = mcpNameParts(name)
  return parts?.server === RESERVED_NAME_PREFIX && !/^_|__/.test(parts.tool) ? parts.tool : null
}

export function centraluServer(server: string): { app?: string } | null {
  if (server === RESERVED_NAME_PREFIX) return {}
  if (server.startsWith(APP_SERVER_PREFIX) && server.length > APP_SERVER_PREFIX.length)
    return { app: server.slice(APP_SERVER_PREFIX.length) }
  return null
}

export function centraluCallOf(
  s: Pick<ToolSummary, 'tool' | 'centralu'>,
): NonNullable<ToolSummary['centralu']> | null {
  if (s.centralu) return s.centralu
  const parts = mcpNameParts(s.tool)
  const origin = parts ? centraluServer(parts.server) : null
  return parts && origin ? { tool: parts.tool, ...origin } : null
}

export function centraluCallLabel(c: NonNullable<ToolSummary['centralu']>, appName?: string): string {
  if (c.label) return c.label
  const words = c.tool.replace(/[_-]+/g, ' ').trim()
  if (c.app) return `${appName ?? c.app}: ${words || c.tool}`
  return words ? sentenceStart(words.replace(/\b(?:app|miniapp)(s?)\b/, 'mini app$1')) : c.tool
}

export function centraluCallTitle(
  s: Pick<ToolSummary, 'tool' | 'title' | 'centralu'>,
  c: NonNullable<ToolSummary['centralu']>,
): string {
  if (s.title === s.tool || s.title === c.label) return ''
  const codexName = `${c.app ? appServerName(c.app) : RESERVED_NAME_PREFIX}: ${c.tool}`
  return s.title.startsWith(codexName) ? s.title.slice(codexName.length).trim() : s.title
}

export function titleHoldsInput(s: Pick<ToolSummary, 'tool' | 'title'>): boolean {
  const cutArguments = s.title.includes(`: ${s.tool} {`) && s.title.endsWith('…}')
  const cutLine = s.title.endsWith(' …')
  return s.title !== s.tool && !cutArguments && !cutLine
}

export function toolCallLine(s: Pick<ToolSummary, 'tool' | 'title' | 'centralu'>): string {
  const c = centraluCallOf(s)
  if (!c) return s.title
  const title = centraluCallTitle(s, c)
  const label = centraluCallLabel(c)
  return title ? `${label}: ${title}` : label
}
