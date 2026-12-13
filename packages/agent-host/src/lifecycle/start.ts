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
  private next = 0

  constructor(private readonly order: readonly StartStep[] = START_ORDER) {}

  at(step: StartStep): void {
    const expected = this.order[this.next]
    if (step !== expected) {
      throw new Error(`host start out of order: "${step}" where "${expected ?? '(the end)'}" comes next (lifecycle/start.ts)`)
    }
    this.next += 1
  }

  done(): void {
    if (this.next !== this.order.length) {
      throw new Error(`host start ended before "${this.order[this.next]}" (lifecycle/start.ts)`)
    }
  }
}

export const hostStdout = {
  line: (text: string): void => void process.stdout.write(`${text}\n`),
  final: (text: string): void => void realOs().files.writeSync(1, `${text}\n`),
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
  io.stderr(message)
  try {
    io.stdout(message)
  } catch {}
  io.exit(1)
}
