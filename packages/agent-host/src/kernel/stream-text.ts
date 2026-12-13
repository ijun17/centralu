import { StringDecoder } from 'node:string_decoder'

function decoderFor(): (chunk: Buffer | string) => string {
  const decoder = new StringDecoder('utf8')
  return (chunk) => (typeof chunk === 'string' ? chunk : decoder.write(chunk))
}

export class Tail {
  private kept = ''
  private readonly decode = decoderFor()
  constructor(private readonly max: number) {}
  push(chunk: Buffer | string): void {
    this.kept += this.decode(chunk)
    if (this.kept.length > this.max) this.kept = this.kept.slice(-this.max)
  }
  get text(): string {
    return this.kept
  }
}

export class LineTail {
  private lines: string[] = []
  constructor(
    private readonly maxLines: number,
    private readonly maxChars: number,
  ) {}
  push(line: string): void {
    this.lines.push(line.length > this.maxChars ? `${line.slice(0, this.maxChars)}…` : line)
    if (this.lines.length > this.maxLines) this.lines.shift()
  }
  get text(): string {
    return this.lines.join('\n')
  }
  snapshot(): string[] {
    return [...this.lines]
  }
}

export type LineSplitter = {
  push(chunk: Buffer | string): void
  flush(): void
}

export function lineSplitter(
  onLine: (line: string) => void,
  opts: { maxLine?: number; cut?: (unfinished: string) => { line: string; keep: string } } = {},
): LineSplitter {
  const decode = decoderFor()
  let partial = ''
  const emit = (line: string) => onLine(line.endsWith('\r') ? line.slice(0, -1) : line)
  return {
    push(chunk) {
      partial += decode(chunk)
      let nl
      while ((nl = partial.indexOf('\n')) >= 0) {
        const line = partial.slice(0, nl)
        partial = partial.slice(nl + 1)
        emit(line)
      }
      if (opts.maxLine !== undefined && partial.length > opts.maxLine) {
        const { line, keep } = opts.cut ? opts.cut(partial) : { line: partial, keep: '' }
        partial = keep
        emit(line)
      }
    },
    flush() {
      const line = partial
      partial = ''
      if (line) emit(line)
    },
  }
}

export function withStderrTail(message: string, proc: { stderrTail?(): string } | null | undefined): string {
  if (!proc?.stderrTail || message.includes('stderr:')) return message
  const tail = proc.stderrTail().trim().slice(-2000)
  return tail ? `${message}. stderr: ${tail}` : message
}
