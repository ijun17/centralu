import { homedir } from 'node:os'
import { APP_SERVER_PREFIX, RESERVED_NAME_PREFIX } from '@cc/protocol'

export type NoticeWords = {
  from: 'Codex'
  label: string
  audience?: 'you' | 'centralu'
  summary?: string
  items?: string[]
  hint?: string
}

const LABELS = {
  configWarning: 'config warning',
  warning: 'warning',
  deprecationNotice: 'deprecation',
  guardianWarning: 'auto-review warning',
  'model/rerouted': 'model rerouted',
  mcpStartup: 'MCP server',
  settings: 'thread settings',
} as const

export type NoticeKind = keyof typeof LABELS

const IGNORED_LINE = /^\s*[\w-]+ \((.+?)\): `([^`]+)` is ignored\.?\s*$/
const IGNORED_HEAD = /^Codex is ignoring \d+ unrecognized configuration settings?\b/

const HYDRATION = /^Full-history hydration is deprecated\b/

const API_METHOD = /`?\b(thread|turn|review)\/[a-z]/

function tilde(path: string): string {
  const home = homedir()
  return home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

function ignoredSettings(text: string): Pick<NoticeWords, 'summary' | 'items' | 'hint'> | null {
  const lines = text.split('\n')
  if (!IGNORED_HEAD.test(lines[0] ?? '')) return null
  const found = lines.slice(1).flatMap((l) => {
    const m = IGNORED_LINE.exec(l)
    return m ? [{ file: tilde(m[1]!), key: m[2]! }] : []
  })
  if (found.length === 0) return null
  const files = [...new Set(found.map((f) => f.file))]
  const n = found.length
  const them = n === 1 ? 'it' : 'them'
  return files.length === 1
    ? {
        summary: `Codex ignored ${n} ${n === 1 ? 'setting' : 'settings'} in \`${files[0]}\``,
        items: found.map((f) => f.key),
        hint: `Codex already runs without ${them}; removing ${them} from the file only silences this notice.`,
      }
    : {
        summary: `Codex ignored ${n} settings in ${files.length} config files`,
        items: found.map((f) => `${f.key} (${f.file})`),
        hint: `Codex already runs without them; removing them from those files only silences this notice.`,
      }
}

export function noticeWords(kind: NoticeKind, text: string, mcpServer?: string): NoticeWords {
  const words: NoticeWords = { from: 'Codex', label: LABELS[kind] }
  const ignored = kind === 'configWarning' || kind === 'warning' ? ignoredSettings(text) : null
  if (ignored) return { ...words, audience: 'you', ...ignored }
  switch (kind) {
    case 'configWarning':
      return { ...words, audience: 'you' }
    case 'deprecationNotice':
      if (HYDRATION.test(text)) {
        return {
          ...words,
          audience: 'centralu',
          summary: 'Codex says Centralu loads thread history in an outdated way',
          hint: 'Nothing to do on your side; Centralu will switch to the paginated API (#342).',
        }
      }
      if (API_METHOD.test(text)) return { ...words, audience: 'centralu' }
      if (/config\.toml|\[features/.test(text)) return { ...words, audience: 'you' }
      return words
    case 'mcpStartup':
      if (mcpServer === RESERVED_NAME_PREFIX) return { ...words, audience: 'centralu' }
      return mcpServer && !mcpServer.startsWith(APP_SERVER_PREFIX) ? { ...words, audience: 'you' } : words
    default:
      return words
  }
}
