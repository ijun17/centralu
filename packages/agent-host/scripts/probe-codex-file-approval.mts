import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openProbe } from './codex-probe-kit.mjs'

let done: () => void = () => {}
const finished = new Promise<void>((r) => (done = r))

const { client, cwd, log } = await openProbe('cc-codex-approval-', {
  onNotification: (n) => {
    if (n.method === 'turn/completed') done()
  },
  onExit: () => done(),
})
writeFileSync(join(cwd, 'notes.txt'), 'alpha\nbeta\n')

const started = await client.request<{ thread?: { id?: string } }>('thread/start', {
  cwd,
  approvalPolicy: 'untrusted',
  sandbox: 'workspace-write',
  ...(process.env.PROBE_MODEL ? { model: process.env.PROBE_MODEL } : {}),
  config: { model_reasoning_summary: 'auto' },
})
const threadId = started.thread?.id
await client.request('turn/start', {
  threadId,
  input: [{ type: 'text', text: 'In notes.txt, change the line "beta" to "gamma". Use your file edit tool, not a shell command. Then stop.' }],
})
const timer = setTimeout(done, 180_000)
await finished
clearTimeout(timer)
await client.dispose()

for (const line of readFileSync(log, 'utf8').trim().split('\n')) {
  const { ms, dir, frame } = JSON.parse(line) as { ms: number; dir: string; frame: { method: string; params?: Record<string, unknown> } }
  const item = frame.params?.item as { type?: string; id?: string } | undefined
  const tag = item ? ` ${item.type} ${item.id}` : frame.params?.itemId ? ` itemId=${String(frame.params.itemId)}` : ''
  if (frame.method.endsWith('/delta') || frame.method.includes('Delta')) continue
  console.log(`${String(ms).padStart(6)}ms ${dir.padEnd(12)} ${frame.method}${tag}`)
}
console.log(`\nnotes.txt now: ${JSON.stringify(readFileSync(join(cwd, 'notes.txt'), 'utf8'))}`)
console.log(`frames: ${log}`)
process.exit(0)
