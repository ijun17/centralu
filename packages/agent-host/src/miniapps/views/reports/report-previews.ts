import { createHash } from 'node:crypto'
import { REPORT_PREVIEW } from '@cc/protocol'
import type { Os } from '../../../os/port.js'

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export function isPreviewPng(b: Uint8Array): boolean {
  if (b.length < 24 || b.length > REPORT_PREVIEW.maxBytes) return false
  if (!PNG_SIGNATURE.every((x, i) => b[i] === x)) return false
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const ihdr = String.fromCharCode(...b.subarray(12, 16))
  return ihdr === 'IHDR' && view.getUint32(16) === REPORT_PREVIEW.width && view.getUint32(20) === REPORT_PREVIEW.height
}

export class ReportPreviews {
  constructor(
    private readonly os: Os,
    private readonly dir: string,
  ) {}

  read(id: string, modifiedAt: number): string | null {
    try {
      const bytes = this.os.files.readFileSync(this.fileOf(id, modifiedAt))
      return isPreviewPng(bytes) ? bytes.toString('base64') : null
    } catch {
      return null
    }
  }

  save(id: string, modifiedAt: number, png: string): boolean {
    const bytes = Buffer.from(png, 'base64')
    if (!isPreviewPng(bytes)) return false
    this.os.files.mkdirSync(this.dir, { recursive: true })
    const key = previewKey(id)
    for (const name of this.names()) if (name.startsWith(`${key}-`)) this.remove(name)
    this.os.files.writeFileSync(this.fileOf(id, modifiedAt), bytes)
    return true
  }

  keepOnly(ids: readonly string[]): void {
    const keys = new Set(ids.map(previewKey))
    for (const name of this.names()) if (!keys.has(name.slice(0, name.indexOf('-')))) this.remove(name)
  }

  private names(): string[] {
    try {
      return this.os.files.readdirSync(this.dir).filter((n) => n.endsWith('.png'))
    } catch {
      return []
    }
  }

  private remove(name: string): void {
    try {
      this.os.files.unlinkSync(this.os.paths.path.join(this.dir, name))
    } catch {}
  }

  private fileOf(id: string, modifiedAt: number): string {
    return this.os.paths.path.join(this.dir, `${previewKey(id)}-${Math.round(modifiedAt)}.png`)
  }
}

function previewKey(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 32)
}
