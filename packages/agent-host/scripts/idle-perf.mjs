import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { startHost } from './host-client.mjs'
const exec = promisify(execFile)

const { host } = await startHost()
console.log('host pid', host.pid, '— observing 10 seconds idle')

const sample = async () => {
  const { stdout } = await exec('ps', ['-o', '%cpu=,rss=', '-p', String(host.pid)])
  const [cpu, rss] = stdout.trim().split(/\s+/).map(Number)
  return { cpu, rssMb: Math.round(rss / 1024) }
}
await sample()
const samples = []
for (let i = 0; i < 5; i++) {
  await new Promise((r) => setTimeout(r, 2000))
  samples.push(await sample())
}
const avgCpu = samples.reduce((a, s) => a + s.cpu, 0) / samples.length
const maxRss = Math.max(...samples.map((s) => s.rssMb))
console.log('idle CPU average: ' + avgCpu.toFixed(2) + '% (target <1%)')
console.log('host RSS max: ' + maxRss + 'MB')
console.log(avgCpu < 1 ? '✅ idle CPU target met' : '❌ idle CPU target missed')
host.kill()
