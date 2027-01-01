import { onTestFinished, vi } from 'vitest'
import { realOs } from '../os/real.js'

export const SILENT = 'git did not answer within 10000 ms'

export function gitSilentOn(question: RegExp): { asked: string[]; answersAgain(): void } {
  const { processes } = realOs()
  const run = processes.run.bind(processes)
  const asked: string[] = []
  const spy = vi.spyOn(processes, 'run').mockImplementation(async (program, args, o) => {
    const line = args.slice(2).join(' ')
    if (!question.test(line)) return run(program, args, o)
    asked.push(line)
    return { code: 1, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), ended: 'timeout' }
  })
  const answersAgain = () => spy.mockRestore()
  onTestFinished(answersAgain)
  return { asked, answersAgain }
}
