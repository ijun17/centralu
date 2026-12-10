import { realOs } from '../os/real.js'

/**
 * The host's start, as data (docs/plans/runtime-unification.md step 3): every row is a step `main.ts` takes, in this order, and
 * `StartSequence` throws at once on a step entered out of turn or skipped, so a change that moves one breaks every test that
 * starts a host instead of shipping. What each position guards:
 */
export const START_ORDER = [
  // ST16: the launcher's variables leave the environment before anything can be spawned
  'launch variables',
  // The data folder (and moving a legacy one) decides where the log goes
  'data folder',
  // HO3: everything said from here on lands in host.log, the PATH probe's and the lock's words included
  'log',
  // PA1: a GUI app has no login-shell PATH; the tools are found before anything looks for them
  'path',
  // LK2: one host per data folder
  'lock',
  // HO6: right after the lock, a signal is held until the shutdown exists
  'hold signals',
  'store',
  // The Assistant's folders renamed with the tools' records of them before any session is restored (#2532)
  'adapters',
  // Windows (#1067): the job that ends this host's work with it, joined before anything is started (lifecycle/work-job.ts)
  'work job',
  // Sessions, apps, terminals and views, then the links and the window's door: wiring only, nothing is pushed to a screen (HO11)
  'services',
  'links',
  // HO13: loopback only, a busy port is a sentence
  'listen',
  // The ready line; the supervisor reads it from stdout
  'ready',
  // Signals, crashes, the parent's pipe, `host.stop`, the keeper's and the window's stop line (HO7, HO10, HO15)
  'endings',
] as const

export type StartStep = (typeof START_ORDER)[number]

/** Follows `main.ts` through `START_ORDER`, and throws the moment it strays */
export class StartSequence {
  private next = 0

  constructor(private readonly order: readonly StartStep[] = START_ORDER) {}

  /** `main.ts` is about to take `step`. It must be the next one in the order */
  at(step: StartStep): void {
    const expected = this.order[this.next]
    if (step !== expected) {
      throw new Error(`host start out of order: "${step}" where "${expected ?? '(the end)'}" comes next (lifecycle/start.ts)`)
    }
    this.next += 1
  }

  /** Every step was taken */
  done(): void {
    if (this.next !== this.order.length) {
      throw new Error(`host start ended before "${this.order[this.next]}" (lifecycle/start.ts)`)
    }
  }
}

/**
 * The host's stdout and its only writer (HO1, docs/runtime-lessons/host-contract.md): protocol lines and final refusals,
 * nothing else; diagnostics go to stderr. The lint keeps every other host file off `process.stdout` and descriptor 1.
 */
export const hostStdout = {
  /** A protocol line (`ready`; under a keeper `swap` and `activity`), kept in order with the others on the one stream */
  line: (text: string): void => void process.stdout.write(`${text}\n`),
  /** A final refusal, synchronously: stdout to a pipe is asynchronous on macOS and the exit follows at once (HO2) */
  final: (text: string): void => void realOs().files.writeSync(1, `${text}\n`),
}

export type RefusalIo = {
  stderr: (line: string) => void
  /** Written to stdout synchronously (`hostStdout.final`) */
  stdout: (line: string) => void
  exit: (code: number) => void
}

const realIo: RefusalIo = {
  stderr: (line) => console.error(line),
  stdout: hostStdout.final,
  exit: (code) => process.exit(code),
}

/**
 * A final refusal (lessons HO2): the host cannot start and trying again gets the same answer (another host owns the folder, a
 * store a newer Centralu wrote, ownership that cannot be read). Said on stderr (host.log) **and** on stdout, synchronously,
 * then exit 1 with no ready line: the supervisor reads only stdout, and stdout to a pipe is asynchronous on macOS while the
 * exit follows at once. The supervisor stops retrying on "already using this data" and "written by a newer Centralu": those
 * phrases are a contract.
 */
export function refuse(message: string, io: RefusalIo = realIo): void {
  io.stderr(message)
  try {
    io.stdout(message)
  } catch {
    // stdout closed: stderr (host.log) has it
  }
  io.exit(1)
}
