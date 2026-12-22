import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync } from 'node:fs'
import { spawnGrouped } from '../dev-services/grouped-child.js'
import { brokerPtyModule, PtyBroker, runPastHost, spawnPty } from '../terminal/terminal.test-helpers.js'
import type { PtyModule } from '../terminal/index.js'
import { powershell as powershellPath } from '../os.js'
import { joinWorkJob } from './work-job.js'

const [out, mode] = process.argv.slice(2) as [string, string]
const broker = PtyBroker.start()
const job = mode === 'join' ? await joinWorkJob() : { state: 'not joined' }

const powershell = powershellPath()
const sleeper = join(out, 'sleeper.cjs')
writeFileSync(sleeper, "require('node:fs').writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 120000)\n")
const startsSleeper = (name: string) =>
  Buffer.from(
    `Start-Process -WindowStyle Hidden -FilePath '${process.execPath}' -ArgumentList '"${sleeper}" "${join(out, `${name}.pid`)}"'; Start-Sleep 120`,
    'utf16le',
  ).toString('base64')
const pty = { cols: 80, rows: 24, cwd: tmpdir(), env: process.env }

spawnGrouped(powershell, ['-NoProfile', '-EncodedCommand', startsSleeper('grouped')], { stdio: 'ignore' })
spawnGrouped('git', ['-c', `alias.sleeper=!'${powershell.replaceAll('\\', '/')}' -NoProfile -EncodedCommand ${startsSleeper('gitsh')}`, 'sleeper'], { stdio: 'ignore', cwd: tmpdir() })
spawnPty(createRequire(import.meta.url)('node-pty') as PtyModule, { file: powershell, args: ['-NoProfile', '-EncodedCommand', startsSleeper('command')] }, pty)
brokerPtyModule(broker).spawn(powershell, ['-NoProfile', '-EncodedCommand', startsSleeper('terminal')], pty)
void runPastHost(broker, {
  launch: { command: process.execPath, args: [sleeper, join(out, 'update.pid')] },
  cwd: out, env: process.env, out: join(out, 'update.out'), err: join(out, 'update.err'), started: () => {},
})

writeFileSync(join(out, 'job.json'), JSON.stringify({ ...job, broker: broker.pid }))
setInterval(() => {}, 60_000)
