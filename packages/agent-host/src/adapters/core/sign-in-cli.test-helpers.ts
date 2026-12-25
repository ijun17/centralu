import type { ToolSetup } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import { pidIn } from '../../process.test-helpers.js'
import type { AgentAdapter } from '../contract.js'
import { ownPid } from '../fake-agent-cli.test-helpers.js'

const { readFileSync, writeFileSync } = realOs().files

export function signInScript(dir: string, cli: { answers: string; out?: string; err?: string; signedIn: string }): string {
  return `
const fs = require('node:fs')
const at = (name) => ${JSON.stringify(`${dir}/`)} + name
const args = process.argv.slice(1)
${cli.answers}
fs.writeFileSync(at('args'), JSON.stringify(args))
let fed = ''
process.stdin.on('data', (d) => (fed += d))
process.stdin.on('end', () => {
  fs.writeFileSync(at('stdin-unfinished'), JSON.stringify(fed))
  fs.renameSync(at('stdin-unfinished'), at('stdin'))
})
process.stdout.write(${JSON.stringify(cli.out ?? '')})
process.stderr.write(${JSON.stringify(cli.err ?? '')})
process.on('SIGTERM', () => {})
fs.writeFileSync(at('pid'), String(process.pid))
setInterval(() => {
  if (!fs.existsSync(at('end'))) return
  const code = Number(fs.readFileSync(at('end'), 'utf8') || NaN)
  if (code === 0) { ${cli.signedIn} }
  if (!Number.isNaN(code)) process.exit(code)
}, 20)
`
}

export async function signInCli(dir: string, adapter: Pick<AgentAdapter, 'setup' | 'detect'>, pids: number[]) {
  const { setup } = adapter
  if (!setup) throw new Error('this adapter has no sign-in')
  const told: ToolSetup[] = []
  const found = (await adapter.detect()).setup
  const ended = new Promise<ToolSetup>((resolve) =>
    setup.onChange((now) => {
      told.push(now)
      if (now.state !== 'signing_in') resolve(now)
    }),
  )
  return {
    setup,
    found,
    told,
    ended,
    async started() {
      const pid = ownPid(await pidIn(`${dir}/pid`))
      pids.push(pid)
      return pid
    },
    end: (code: number) => writeFileSync(`${dir}/end`, String(code)),
    read: (name: 'args' | 'stdin'): unknown => JSON.parse(readFileSync(`${dir}/${name}`, 'utf8')),
  }
}
