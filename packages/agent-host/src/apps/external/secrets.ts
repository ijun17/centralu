import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isObj } from '../../kernel/json-value.js'
import { PrivateJsonFile, type FileTrouble } from './private-json-file.js'

/**
 * The values behind app secrets (M4 A-3, from the plan "data and secrets live outside the
 * repository").
 *
 * The manifest lists **only the names** (since it gets committed and shared with the team). Values
 * live in a single mode-0600 file in this machine's host data folder — v1 uses a file instead of the
 * keychain (the plan allows either). Each app gets its own section, and only the names an app
 * **declares** are put into that app's environment: even if a value is stored, removing its name
 * from the manifest means the app no longer receives it.
 *
 * This file never writes a value anywhere (logs, the run ledger, error text). Masking values is the
 * writer's job (`redactor`) — it lives here because this is where the list of values to mask is
 * known.
 */

export const SECRETS_FILE = 'app-secrets.json'

type SecretsDoc = Record<string, Record<string, string>>

export class SecretStore {
  /*
   * An unreadable file is moved aside, not overwritten (#841 item 2): read as empty, it would be replaced by the next `set()`,
   * and one damaged byte would cost every app every value. Moving it aside rather than refusing every `set()` until a person
   * repairs it by hand: the copy aside keeps the values for whoever wants them back, and re-entering a key on the screen is the
   * fix a person can actually reach. `set()` is refused only while the file could not be moved and is still in place.
   */
  private file: PrivateJsonFile<SecretsDoc>
  /**
   * Why each copy this host moved aside could not be read (#944). The file forgets at its next write, and one app's value
   * entered again says nothing of the others', whose lines keep saying why while this host runs
   */
  private whyMoved = new Map<string, string>()

  constructor(private readonly dataRoot: string) {
    this.file = new PrivateJsonFile(join(dataRoot, SECRETS_FILE), {
      label: SECRETS_FILE,
      empty: () => ({}),
      valid: (doc): doc is SecretsDoc => isObj(doc),
      lost: 'Apps start without secrets until they are entered again',
    })
  }

  /**
   * Whether the saved secrets could not be read, as it concerns this app (#944): the file is stuck in place (null for where it
   * went, until it reads again), or a copy moved aside is in the data folder and this app has no value in the current file. One
   * file holds every app's values: re-entering app A's value says nothing of app B's, so each app's line goes when that app has
   * a value again. Read from the folder, not kept, so a restart finds it; why the copy was moved is known only to the host that
   * moved it, and said while that host runs.
   */
  trouble(appKey: string): FileTrouble | null {
    const doc = this.read()
    const met = this.file.trouble
    if (met && met.movedTo === null) return met
    if (Object.keys(doc[appKey] ?? {}).length > 0) return null
    const copy = this.newestCopy()
    const why = copy && this.whyMoved.get(copy.movedTo)
    return copy && why ? { ...copy, reason: why } : copy
  }

  /** The document, noting why a copy it moved aside could not be read (`whyMoved`) */
  private read(): SecretsDoc {
    const doc = this.file.read()
    const met = this.file.trouble
    if (met?.movedTo && met.reason) this.whyMoved.set(met.movedTo, met.reason)
    return doc
  }

  /** The newest `app-secrets.json.unreadable-<ms>` in the data folder, or null */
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

  /** All values stored for this app (regardless of declaration) */
  all(appKey: string): Record<string, string> {
    return { ...(this.read()[appKey] ?? {}) }
  }

  /**
   * The names that have a value stored for this app — **never carries the values.** This is what
   * the app list uses to show "which secrets are set" (E, the secrets section). Since the list gets
   * re-read on every broadcast, the return type itself prevents a value-carrying object from ever
   * reaching the list side.
   */
  names(appKey: string): Set<string> {
    return new Set(Object.keys(this.read()[appKey] ?? {}))
  }

  /** The values to hand to the app — only the names its manifest declares */
  forApp(appKey: string, declared: readonly string[]): Record<string, string> {
    const stored = this.read()[appKey] ?? {}
    const out: Record<string, string> = {}
    for (const name of declared) {
      const v = stored[name]
      if (typeof v === 'string') out[name] = v
    }
    return out
  }

  /**
   * Clears every value kept for the apps of one scope (`<scope>/<app id>` keys) — a deleted project's (#1141). Writes
   * nothing when there is none, so a project without app secrets never touches the file
   */
  forgetScope(scope: string): void {
    const doc = this.read()
    const gone = Object.keys(doc).filter((key) => key.startsWith(`${scope}/`))
    if (gone.length === 0) return
    for (const key of gone) delete doc[key]
    this.file.write(doc)
  }

  /**
   * Copies one app's values to another key (#1141): a user-folder app registered as a project. Only names the new key
   * has no value for, so a value set since is never written over; the old key keeps its values (a previous build may
   * still read them). Writes nothing when there is nothing to copy.
   */
  carry(from: string, to: string): void {
    const doc = this.read()
    const have = doc[to] ?? {}
    const add = Object.entries(doc[from] ?? {}).filter(([name]) => !(name in have))
    if (add.length === 0) return
    doc[to] = { ...have, ...Object.fromEntries(add) }
    this.file.write(doc)
  }

  /** Writes a value (`value`) or clears it (`null`) */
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

/**
 * The cap on the length of a value a person enters (E, the secrets section). An API key or token
 * runs to a few hundred characters, a PEM key to a few KiB. Since this value gets passed as an
 * environment variable, a larger cap would enlarge the entire environment the app's command line
 * starts with.
 */
const SECRET_VALUE_MAX_CHARS = 16 * 1024

/** The shortest value masked, so the shortest accepted: a shorter one would be set and then logged unmasked (#2734) */
const SECRET_VALUE_MIN_CHARS = 4

/**
 * The problem with a value someone wants to set — null if there is none. **Never carries the value
 * in the message**: this message travels all the way to the screen as an RPC error.
 *
 * An empty value is not accepted. Clearing has its own separate `null`, and treating an empty string
 * as "set" would leave the list saying "present" while the app receives an empty variable and fails
 * with "no key". A NUL character cannot be carried in an environment variable (spawn rejects it).
 */
export function secretValueProblem(value: string): string | null {
  if (value.length === 0) return 'Enter a value, or clear the secret instead'
  if (value.length < SECRET_VALUE_MIN_CHARS) return `A secret needs at least ${SECRET_VALUE_MIN_CHARS} characters`
  if (value.length > SECRET_VALUE_MAX_CHARS) return `A secret can be at most ${SECRET_VALUE_MAX_CHARS} characters`
  if (value.includes('\0')) return 'A secret cannot contain a NUL character'
  return null
}

/**
 * Builds a function that replaces secret values with `[redacted:name]`. If there are no values,
 * returns the identity function.
 *
 * Longer values are replaced first — if one secret is a substring of another (a token and its
 * prefix), replacing the shorter one first would leave the remainder of the longer one exposed.
 * Values shorter than `SECRET_VALUE_MIN_CHARS` are never masked (a store written before that floor may hold one):
 * masking a value like `a` or `1` would turn the whole record into confetti.
 */
/** The shortest line of a multi-line secret masked on its own: a PEM line is 64, a JSON key's line longer */
const SECRET_LINE_MIN_CHARS = 16

/**
 * What `redactor` returns. `reach` is the length of the longest text it masks: a reader that has to cut a stream
 * somewhere keeps that many characters back, so the cut never lands inside a value (#1142). Absent on a plain function.
 */
export type Redact = ((text: string) => string) & { reach?: number }

export function redactor(secrets: Record<string, string>): Redact {
  /*
   * Each value also in its JSON-escaped form (#838): a run record keeps the arguments as JSON (`describeArgs`), where a value
   * with a line break, a quote, a backslash or a control character is spelled differently (`\n`, `\"`), so a multi-line key (a
   * PEM, a service account's JSON) passed as an argument would be kept unmasked. Both forms are sorted together, longest first,
   * by the same rule as the values. And each line of a multi-line value on its own: the app's log is masked a line at a time
   * (`AppLog`), so a PEM printed raw never matches the whole value, and every line of the key would go to the log. A line
   * shorter than `SECRET_LINE_MIN_CHARS` is left out, as a short value is: `}` or an empty line would mask half the log.
   */
  const pairs = Object.entries(secrets)
    .filter(([, v]) => v.length >= SECRET_VALUE_MIN_CHARS)
    .flatMap(([name, v]): [string, string][] => {
      const escaped = JSON.stringify(v).slice(1, -1)
      const forms: [string, string][] = escaped === v ? [[name, v]] : [[name, v], [name, escaped]]
      // A value with a line break in it, however many of its lines are long enough to mask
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

/**
 * An error the app raised, with its message masked (#1142). The same error when nothing in it needed masking;
 * otherwise a new one under the same name, since the stack of the original holds the unmasked message too.
 */
export function maskedError(err: unknown, redact: (text: string) => string): Error {
  if (!(err instanceof Error)) return new Error(redact(String(err)))
  const message = redact(err.message)
  if (message === err.message) return err
  return Object.assign(new Error(message), { name: err.name })
}
