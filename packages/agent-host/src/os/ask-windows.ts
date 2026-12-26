import type { Os } from './port.js'
import { findOnPath, wslDrives } from './rules.js'

type WindowsHeard = { said: string } | 'silent' | 'nobody' | 'cannot ask'

type AskOs = Pick<Os, 'files' | 'processes' | 'env'>

const LONGEST_ANSWER_BYTES = 4096
const STOP_GRACE_MS = 200

export function windowsAround(os: AskOs): ((url: string, answerMs: number, withinMs: number) => Promise<WindowsHeard>) | null {
  const read = (path: string) => {
    try {
      return os.files.readFileSync(path, 'utf8')
    } catch {
      return null
    }
  }
  const drives = wslDrives(read('/proc/sys/kernel/osrelease'), read('/etc/wsl.conf'))
  if (drives === null) return null
  const curl = findOnPath('curl.exe', os.env.all(), 'posix', (path) => os.files.existsSync(path)) ?? `${drives}c/Windows/System32/curl.exe`
  return async (url, answerMs, withinMs) => {
    const args = ['-q', '--silent', '--noproxy', '127.0.0.1', '--max-time', String(answerMs / 1000), '--write-out', '\\n%{time_connect}', url]
    const run = await os.processes.run(curl, args, { timeoutMs: withinMs, stopGraceMs: STOP_GRACE_MS, maxBuffer: LONGEST_ANSWER_BYTES, contained: false }).catch(() => null)
    if (!run) return 'cannot ask'
    if (run.ended === 'overflow') return 'silent'
    const [, said, connected] = /^([\s\S]*)\n([\d.]+)$/.exec(run.stdout.toString('utf8')) ?? []
    if (said === undefined) return run.ended ? 'nobody' : 'cannot ask'
    if (run.code === 0) return { said }
    return Number(connected) > 0 ? 'silent' : 'nobody'
  }
}
