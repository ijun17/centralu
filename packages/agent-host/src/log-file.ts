import { closeSync, existsSync, fchmodSync, openSync, statSync, writeSync } from 'node:fs'
import { traitsFor } from './os.js'
import { realOs } from './os/real.js'

export const MAX_LOG_BYTES = 8 * 1024 * 1024

export function rotateIfLarge(path: string, maxBytes: number = MAX_LOG_BYTES): boolean {
  try {
    if (!existsSync(path) || statSync(path).size < maxBytes) return false
    realOs().files.renameSync(path, `${path}.1`)
    return true
  } catch {
    return false
  }
}

function sizeOf(path: string): number {
  try {
    return existsSync(path) ? statSync(path).size : 0
  } catch {
    return 0
  }
}

export class RollingFile {
  private fd: number | null = null
  private written: number
  private closed = false

  constructor(
    private readonly path: string,
    private readonly maxBytes: number = MAX_LOG_BYTES,
  ) {
    rotateIfLarge(path, maxBytes)
    this.written = sizeOf(path)
    try {
      this.fd = openSync(path, 'a', 0o600)
      if (traitsFor().modesGuardFiles) fchmodSync(this.fd, 0o600)
    } catch {}
  }

  get isOpen(): boolean {
    return this.fd !== null
  }

  write(text: string): void {
    if (this.closed) return
    try {
      if (this.fd !== null) writeSync(this.fd, text)
      this.written += Buffer.byteLength(text)
      if (this.written >= this.maxBytes) this.roll()
    } catch {}
  }

  close(): void {
    this.closed = true
    this.closeFd()
  }

  private closeFd(): void {
    try {
      if (this.fd !== null) closeSync(this.fd)
    } catch {}
    this.fd = null
  }

  private roll(): void {
    this.closeFd()
    try {
      realOs().files.renameSync(this.path, `${this.path}.1`)
    } catch {}
    try {
      this.fd = openSync(this.path, 'a', 0o600)
    } catch {}
    this.written = 0
  }
}

export function lineStamps(now: () => Date = () => new Date()): (text: string) => string {
  let atLineStart = true
  return (text) => {
    const at = now().toISOString()
    const out = text.split('\n').map((part, i) => ((i > 0 || atLineStart) && part.trim() !== '' ? `${at} ${part}` : part)).join('\n')
    if (text) atLineStart = text.endsWith('\n')
    return out
  }
}

export function teeStderrToFile(path: string, maxBytes: number = MAX_LOG_BYTES, passOn = true): () => void {
  const file = new RollingFile(path, maxBytes)
  if (!file.isOpen) return () => {}

  const original = process.stderr.write.bind(process.stderr)
  const stamp = lineStamps()

  process.stderr.write = ((chunk: unknown, enc?: unknown, cb?: unknown) => {
    try {
      file.write(stamp(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')))
    } catch {}
    return original((passOn || !file.isOpen ? chunk : '') as never, enc as never, cb as never)
  }) as typeof process.stderr.write

  return () => {
    process.stderr.write = original
    file.close()
  }
}

export function startupBanner(info: { build: string; db: string; pid: number }): string {
  return [
    '',
    '='.repeat(72),
    '[agent-host] started',
    `  build ${info.build}`,
    `  node  ${process.version}`,
    `  pid   ${info.pid}`,
    `  db    ${info.db}`,
    '='.repeat(72),
  ].join('\n')
}

export function hostLogPath(dataDir: string): string {
  return `${dataDir}/host.log`
}
