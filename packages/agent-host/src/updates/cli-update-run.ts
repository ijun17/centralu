import type { ToolName } from '@cc/protocol'
import type { UpdateRun } from '../adapters/self-update.js'
import { HOUR_MS } from '../kernel/time-constants.js'
import type { Os, RunPastHost } from '../os/port.js'
import { realOs } from '../os/real.js'

const LOOK_AGAIN_MS = 500

type RunOs = Pick<Os, 'files' | 'paths' | 'processes' | 'clock' | 'env'>

export type CliUpdates = { run(tool: ToolName): UpdateRun; output(tool: ToolName): { out: string; err: string }; ended(tool: ToolName): Promise<boolean> }

export function cliUpdates(o: { folder: string; start: RunPastHost; os?: RunOs }): CliUpdates {
  const os = o.os ?? realOs()
  const { files, processes, clock } = os
  const fileOf = (tool: ToolName, ending: string) => os.paths.path.join(o.folder, `${tool}.${ending}`)
  const whileAlive = async (pid: number, stillWaiting: () => boolean) => {
    while (processes.alive(pid) && stillWaiting()) await clock.sleep(LOOK_AGAIN_MS)
  }
  const ended = async (tool: ToolName): Promise<boolean> => {
    const mark = files.statSync(fileOf(tool, 'pid'), { throwIfNoEntry: false })
    if (!mark) return false
    const pid = Number(files.readFileSync(fileOf(tool, 'pid'), 'utf8'))
    const ran = processes.alive(pid)
    await whileAlive(pid, () => clock.now() - mark.mtimeMs < HOUR_MS)
    return ran
  }
  const run = (tool: ToolName): UpdateRun => async (launch) => {
    const file = (ending: string) => fileOf(tool, ending)
    const running = file('pid')
    files.mkdirSync(o.folder, { recursive: true, mode: 0o700 })
    await ended(tool)
    let pid: number | undefined
    const code = await o.start({
      launch,
      cwd: o.folder,
      env: os.env.all(),
      out: file('out'),
      err: file('err'),
      started: (p) => {
        pid = p
        files.writeFileSync(running, String(p))
      },
    }).catch((e: unknown) => {
      if (pid === undefined) throw e
      return null
    })
    if (pid !== undefined) await whileAlive(pid, () => true)
    files.rmSync(running, { force: true })
    return { code, out: files.readFileSync(file('out'), 'utf8'), err: files.readFileSync(file('err'), 'utf8') }
  }
  return { run, output: (tool) => ({ out: fileOf(tool, 'out'), err: fileOf(tool, 'err') }), ended }
}
