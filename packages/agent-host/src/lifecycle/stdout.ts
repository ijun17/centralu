import { realOs } from '../os/real.js'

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
