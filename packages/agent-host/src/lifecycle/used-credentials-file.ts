import { errnoCode } from '../os/errors.js'
import type { Os } from '../os/port.js'
import { writeFileWhole } from '../os/write-file-whole.js'
import { encodeUsedRecord, parseUsedRecords, type UsedCredentials, type UsedRecord } from './serve-credentials.js'

const USED_CREDENTIALS_FILE = 'serve-used.jsonl'

export function usedCredentialsPath(serveState: string, os: Os): string {
  const { path } = os.paths
  return path.join(path.dirname(serveState), USED_CREDENTIALS_FILE)
}

const REWRITE_AT = 4

const READ_AT_MOST = 1 << 20

const NEWLINE = 0x0a

const codeOf = (e: unknown): string => errnoCode(e) ?? 'error'

export class UsedCredentialsFile {
  private lines = 0
  private offset = 0
  private identity: string | null = null
  private atEnd = false
  private pending = 0

  constructor(
    private readonly path: string,
    private readonly used: UsedCredentials,
    private readonly os: Os,
    private readonly max = 256,
    private readonly log: (line: string) => void = (l) => console.error(l),
    private readonly readAtMost = READ_AT_MOST,
  ) {}

  load(): void {
    this.refresh()
    this.shorten()
  }

  refresh(): void {
    const taken = this.readNew()
    if (taken.length > 0) this.used.load(taken)
  }

  settle(listed: readonly { id: string; verifier?: string; publicKey?: string }[], now: number = Date.now()): void {
    const { noted, restored, dropped } = this.used.settle(listed, now)
    if (noted.length + restored.length > 0) this.append([...noted, ...restored])
    if (dropped > 0) this.rewrite()
  }

  private readNew(): UsedRecord[] {
    let fd: number | null = null
    try {
      fd = this.os.files.openSync(this.path, 'r')
      const st = this.os.files.fstatSync(fd)
      if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' })
      const identity = `${st.dev}:${st.ino}`
      if (identity !== this.identity || st.size < this.offset) {
        this.offset = 0
        this.lines = 0
        this.pending = 0
        this.identity = identity
      }
      let from = this.offset
      let cut = false
      if (st.size - from > this.readAtMost) {
        this.log(`[agent-host] ${Math.ceil((st.size - from) / 1024)} KiB were added to the file of used credentials since it was last read; the newest ${Math.floor(this.readAtMost / 1024)} KiB are taken in, the rest is skipped`)
        from = st.size - this.readAtMost
        cut = true
      }
      const buf = Buffer.alloc(st.size - from)
      let got = 0
      while (got < buf.length) {
        const n = this.os.files.readSync(fd, buf, got, buf.length - got, from + got)
        if (n === 0) break
        got += n
      }
      const end = buf.subarray(0, got).lastIndexOf(NEWLINE) + 1
      this.pending = 0
      this.offset = from + end
      this.atEnd = this.offset === st.size
      const start = cut ? buf.indexOf(NEWLINE) + 1 : 0
      if (end <= start) return []
      const records = parseUsedRecords(buf.subarray(start, end).toString('utf8'))
      this.lines += records.length
      return records
    } catch (e) {
      this.atEnd = false
      if (codeOf(e) === 'ENOENT') {
        this.offset = 0
        this.lines = 0
        this.pending = 0
        this.identity = null
        this.atEnd = true
      } else {
        this.log(`[agent-host] the file of used credentials cannot be read (${codeOf(e)}); it starts empty`)
      }
      return []
    } finally {
      if (fd !== null) {
        try {
          this.os.files.closeSync(fd)
        } catch {}
      }
    }
  }

  private endsInTornLine(): boolean {
    let fd: number | null = null
    try {
      fd = this.os.files.openSync(this.path, 'r')
      const size = this.os.files.fstatSync(fd).size
      if (size === 0) return false
      const last = Buffer.alloc(1)
      return this.os.files.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== NEWLINE
    } catch {
      return false
    } finally {
      if (fd !== null) {
        try {
          this.os.files.closeSync(fd)
        } catch {}
      }
    }
  }

  add(record: UsedRecord): void {
    this.append([record])
  }

  private append(records: readonly UsedRecord[]): void {
    let fd: number | null = null
    try {
      fd = this.os.files.openSync(this.path, 'a', 0o600)
      const before = this.os.files.fstatSync(fd)
      const identity = `${before.dev}:${before.ino}`
      const caught = before.isFile() && before.size === this.offset && (identity === this.identity || (this.identity === null && before.size === 0))
      const lead = caught || !this.endsInTornLine() ? '' : '\n'
      const bytes = Buffer.from(lead + records.map(encodeUsedRecord).join(''), 'utf8')
      let wrote = 0
      while (wrote < bytes.length) {
        const n = this.os.files.writeSync(fd, bytes.subarray(wrote))
        if (n <= 0) throw Object.assign(new Error('nothing written'), { code: 'EIO' })
        wrote += n
      }
      if (caught && this.os.files.fstatSync(fd).size === before.size + bytes.length) {
        this.offset = before.size + bytes.length
        this.lines += records.length
        this.identity = identity
        this.atEnd = true
      } else {
        this.pending += records.length
      }
    } catch (e) {
      this.log(`[agent-host] a used full credential could not be written down (${codeOf(e)}); the hubs are still told`)
      return
    } finally {
      if (fd !== null) {
        try {
          this.os.files.closeSync(fd)
        } catch {}
      }
    }
    this.shorten()
  }

  private shorten(): void {
    if (this.lines + this.pending > this.max * REWRITE_AT) this.rewrite()
  }

  private rewrite(): void {
    this.refresh()
    if (!this.atEnd) return
    const records = this.used.records()
    const text = records.map(encodeUsedRecord).join('')
    try {
      writeFileWhole(this.os.files, this.path, text, { mode: 0o600 })
    } catch (e) {
      this.log(`[agent-host] the file of used credentials could not be shortened (${codeOf(e)})`)
      return
    }
    this.offset = 0
    this.lines = 0
    this.pending = 0
    this.identity = null
    this.readNew()
  }
}
