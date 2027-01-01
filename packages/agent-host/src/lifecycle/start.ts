import { errorMessage } from '@cc/protocol'
import { errnoCode } from '../os/errors.js'
import { realOs } from '../os/real.js'

export const START_ORDER = [
  'launch variables',
  'data folder',
  'log',
  'path',
  'lock',
  'hold signals',
  'store',
  'adapters',
  'work job',
  'services',
  'links',
  'listen',
  'ready',
  'endings',
] as const

export type StartStep = (typeof START_ORDER)[number]

export class StartSequence {
  private readonly began: number[] = []

  constructor(
    private readonly order: readonly StartStep[] = START_ORDER,
    private readonly now: () => number = () => performance.now(),
  ) {}

  at(step: StartStep): void {
    const expected = this.order[this.began.length]
    if (step !== expected) {
      throw new Error(`host start out of order: "${step}" where "${expected ?? '(the end)'}" comes next (lifecycle/start.ts)`)
    }
    this.began.push(this.now())
  }

  get current(): StartStep | undefined {
    return this.order[this.began.length - 1]
  }

  done(): string {
    if (this.began.length !== this.order.length) {
      throw new Error(`host start ended before "${this.order[this.began.length]}" (lifecycle/start.ts)`)
    }
    let last = 0
    const took = ['before the first step', ...this.order].map((step, i) => {
      const end = Math.round(this.began[i] ?? this.now())
      const said = `${step} ${end - last}`
      last = end
      return said
    })
    return `[agent-host] start took ${last} ms: ${took.join(', ')}`
  }
}

export const hostStdout = {
  line: (text: string): void => void process.stdout.write(`${text}\n`),
  final: (text: string): void => void realOs().files.writeSync(1, `${text}\n`),
}

export function whyStartFailed(e: unknown, sqliteFile: () => string): string {
  return errnoCode(e)?.startsWith('SQLITE_') ? `Could not use ${sqliteFile()}: ${errorMessage(e)}` : errorMessage(e)
}

export type RefusalIo = {
  stderr: (line: string) => void
  stdout: (line: string) => void
  exit: (code: number) => void
}

const realIo: RefusalIo = {
  stderr: (line) => console.error(line),
  stdout: hostStdout.final,
  exit: (code) => process.exit(code),
}

export function refuse(message: string, io: RefusalIo = realIo): void {
  io.stderr(`[agent-host] ${message}`)
  try {
    io.stdout(message)
  } catch {}
  io.exit(1)
}
