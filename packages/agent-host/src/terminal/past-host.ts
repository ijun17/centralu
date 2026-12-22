import { realOs } from '../os/real.js'
import type { PastHostRun } from '../os/port.js'
import type { PtyBroker } from './broker-pty.js'

export function runPastHost(broker: PtyBroker | null, r: PastHostRun): Promise<number | null> {
  return broker ? broker.runPastHost(r) : runInItsOwnGroup(r)
}

async function runInItsOwnGroup(r: PastHostRun): Promise<number | null> {
  const { files, processes } = realOs()
  const fds = [r.out, r.err].map((path) => files.openSync(path, 'w', 0o600))
  try {
    const child = processes.start(r.launch.command, r.launch.args, { cwd: r.cwd, env: r.env, stdio: ['ignore', ...fds], contained: true })
    if (child.pid !== undefined) r.started(child.pid)
    const end = await child.exited
    if (end.error) throw end.error
    return end.code
  } finally {
    for (const fd of fds) files.closeSync(fd)
  }
}
