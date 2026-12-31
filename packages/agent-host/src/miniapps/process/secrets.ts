import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { SECRET_VALUE_MIN_CHARS } from '@cc/protocol'
import { isObj } from '../../kernel/json-value.js'
import { PrivateJsonFile, type FileTrouble } from './private-json-file.js'

export const SECRETS_FILE = 'app-secrets.json'

type SecretsDoc = Record<string, Record<string, string>>

export class SecretStore {
  private file: PrivateJsonFile<SecretsDoc>
  private whyMoved = new Map<string, string>()

  constructor(private readonly dataRoot: string) {
    this.file = new PrivateJsonFile(join(dataRoot, SECRETS_FILE), {
      label: SECRETS_FILE,
      empty: () => ({}),
      valid: (doc): doc is SecretsDoc => isObj(doc),
      lost: 'Mini apps start without secrets until they are entered again',
    })
  }

  trouble(appKey: string): FileTrouble | null {
    const doc = this.read()
    const met = this.file.trouble
    if (met && met.movedTo === null) return met
    if (Object.keys(doc[appKey] ?? {}).length > 0) return null
    const copy = this.newestCopy()
    const why = copy && this.whyMoved.get(copy.movedTo)
    return copy && why ? { ...copy, reason: why } : copy
  }

  private read(): SecretsDoc {
    const doc = this.file.read()
    const met = this.file.trouble
    if (met?.movedTo && met.reason) this.whyMoved.set(met.movedTo, met.reason)
    return doc
  }

  private newestCopy(): { movedTo: string; at: number } | null {
    let names: string[]
    try {
      names = readdirSync(this.dataRoot)
    } catch {
      return null
    }
    let newest: { movedTo: string; at: number } | null = null
    for (const name of names) {
      const at = Number(/^app-secrets\.json\.unreadable-(\d+)$/.exec(name)?.[1])
      if (Number.isSafeInteger(at) && (!newest || at > newest.at)) newest = { movedTo: name, at }
    }
    return newest
  }

  all(appKey: string): Record<string, string> {
    return { ...(this.read()[appKey] ?? {}) }
  }

  redactAll(): Redact {
    return redactorOf(Object.values(this.read()).flatMap((secrets) => Object.entries(secrets)))
  }

  names(appKey: string): Set<string> {
    return new Set(Object.keys(this.read()[appKey] ?? {}))
  }

  forApp(appKey: string, declared: readonly string[]): Record<string, string> {
    const stored = this.read()[appKey] ?? {}
    const out: Record<string, string> = {}
    for (const name of declared) {
      const v = stored[name]
      if (typeof v === 'string') out[name] = v
    }
    return out
  }

  forgetScope(scope: string): void {
    const doc = this.read()
    const gone = Object.keys(doc).filter((key) => key.startsWith(`${scope}/`))
    if (gone.length === 0) return
    for (const key of gone) delete doc[key]
    this.file.write(doc)
  }

  carry(from: string, to: string): void {
    const doc = this.read()
    const have = doc[to] ?? {}
    const add = Object.entries(doc[from] ?? {}).filter(([name]) => !(name in have))
    if (add.length === 0) return
    doc[to] = { ...have, ...Object.fromEntries(add) }
    this.file.write(doc)
  }

  set(appKey: string, name: string, value: string | null): void {
    const doc = this.read()
    const cur = { ...(doc[appKey] ?? {}) }
    if (value === null) delete cur[name]
    else cur[name] = value
    if (Object.keys(cur).length === 0) delete doc[appKey]
    else doc[appKey] = cur
    this.file.write(doc)
  }
}

const SECRET_LINE_MIN_CHARS = 16

export type Redact = ((text: string) => string) & { reach?: number }

export const redactor = (secrets: Record<string, string>): Redact => redactorOf(Object.entries(secrets))

function redactorOf(secrets: [string, string][]): Redact {
  const pairs = secrets
    .filter(([, v]) => v.length >= SECRET_VALUE_MIN_CHARS)
    .flatMap(([name, v]): [string, string][] => {
      const escaped = JSON.stringify(v).slice(1, -1)
      const forms: [string, string][] = escaped === v ? [[name, v]] : [[name, v], [name, escaped]]
      if (!/[\r\n]/.test(v)) return forms
      const lines = v.split(/\r?\n|\r/).map((l) => l.trim()).filter((l) => l.length >= SECRET_LINE_MIN_CHARS)
      return [...forms, ...lines.map((l): [string, string] => [name, l])]
    })
    .sort((a, b) => b[1].length - a[1].length)
  if (pairs.length === 0) return Object.assign((t: string) => t, { reach: 0 })
  const redact = (text: string) => {
    let out = text
    for (const [name, value] of pairs) out = out.split(value).join(`[redacted:${name}]`)
    return out
  }
  return Object.assign(redact, { reach: pairs[0]![1].length })
}

export function maskedError(err: unknown, redact: (text: string) => string): Error {
  if (!(err instanceof Error)) return new Error(redact(String(err)))
  const message = redact(err.message)
  if (message === err.message) return err
  return Object.assign(new Error(message), { name: err.name })
}
