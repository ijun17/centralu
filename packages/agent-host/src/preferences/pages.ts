import { randomBytes, randomUUID } from 'node:crypto'
import { PAGE_FILE_MAX_BYTES, PageFileName, THEME_PRESETS, errorMessage, looksShown, type NormalizedEvent, type PageFile, type PageFolder, type UiPreferences } from '@cc/protocol'
import type { OsWatcher } from '../os/port.js'
import { errnoCode } from '../os/errors.js'
import { realOs } from '../os/real.js'
import { writeFileWhole } from '../os/write-file-whole.js'
import { rpcError } from '../kernel/rpc-error.js'

const ENDING = /\.html$/i
const SETTLE_MS = 100
const ANSWER_MS = 5_000
const REMOVED_DIR = '.removed'

const { files: disk, paths } = realOs()
const at = paths.path

export class PageFiles {
  private watcher: OsWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private readonly asked = new Map<string, (says: string[] | null) => void>()

  readonly dir: string

  constructor(
    dataRoot: string,
    private readonly emit: (e: NormalizedEvent) => void,
    private readonly answerMs = ANSWER_MS,
  ) {
    this.dir = at.join(dataRoot, 'pages')
  }

  follow(prefs: UiPreferences): void {
    this.close()
    if (looksShown(prefs).some((name) => !THEME_PRESETS.some((p) => p.id === name) || disk.existsSync(this.pathOf(name)))) this.watch()
  }

  private watch(): void {
    this.watcher?.close()
    try {
      disk.mkdirSync(this.dir, { recursive: true })
      this.watcher = disk.watch(this.dir, {}, (_event, name) => {
        if (!name || ENDING.test(name) || name === at.basename(this.dir)) this.settle()
      })
      this.watcher.on('error', () => {
        this.watcher?.close()
        if (!disk.existsSync(this.dir)) this.settle()
      })
    } catch (e) {
      console.error(`[pages] a save does not show by itself, the folder cannot be watched: ${errorMessage(e)}`)
    }
  }

  private settle(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      this.watch()
      this.changed()
    }, SETTLE_MS)
  }

  close(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  changed(): void {
    this.emit({ type: 'pages_changed' })
  }

  async names(): Promise<string[]> {
    const entries = await disk.promises.readdir(this.dir).catch((e: unknown): string[] => {
      if (errnoCode(e) === 'ENOENT') return []
      throw e
    })
    return entries.filter((n) => ENDING.test(n)).map((n) => n.replace(ENDING, ''))
  }

  async list(): Promise<PageFolder> {
    const names = await this.names().catch((): string[] => [])
    const files = await Promise.all(names.filter((n) => PageFileName.safeParse(n).success).sort().map((name) => this.read(name)))
    return { folder: this.dir, files: files.flatMap((f) => f ?? []) }
  }

  async read(name: string): Promise<PageFile | null> {
    const path = this.pathOf(name)
    try {
      return { name, path, text: (await disk.promises.stat(path)).size > PAGE_FILE_MAX_BYTES ? '' : await disk.promises.readFile(path, 'utf8') }
    } catch {
      return null
    }
  }

  async write(name: string, text: string): Promise<void> {
    await disk.promises.mkdir(this.dir, { recursive: true })
    writeFileWhole(disk, this.pathOf(name), text)
  }

  async remove(name: string): Promise<string | null> {
    const from = this.pathOf(name)
    if (!disk.existsSync(from)) return null
    const kept = at.join(this.dir, REMOVED_DIR)
    await disk.promises.mkdir(kept, { recursive: true })
    const to = at.join(kept, `${name}-${Date.now()}-${randomBytes(3).toString('hex')}.html`)
    await disk.promises.rename(from, to)
    this.changed()
    return to
  }

  ask(name: string): Promise<string[] | null> {
    const requestId = randomUUID()
    return new Promise<string[] | null>((answer) => {
      const late = setTimeout(() => answer(null), this.answerMs)
      this.asked.set(requestId, (says) => {
        clearTimeout(late)
        answer(says)
      })
      this.emit({ type: 'page_question', requestId, name })
    }).finally(() => this.asked.delete(requestId))
  }

  answer(requestId: string, says: string[]): void {
    this.asked.get(requestId)?.(says)
  }

  private pathOf(name: string): string {
    if (!PageFileName.safeParse(name).success) throw rpcError(`Not a name for a page or theme: ${name}`)
    return at.join(this.dir, `${name}.html`)
  }
}
