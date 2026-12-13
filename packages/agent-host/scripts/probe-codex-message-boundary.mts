import { readFileSync } from 'node:fs'
import { openProbe } from './codex-probe-kit.mjs'

let done: () => void = () => {}
const finished = new Promise<void>((r) => (done = r))

const { client, cwd, log } = await openProbe('cc-codex-boundary-', {
  onNotification: (n) => {
    if (n.method === 'turn/completed') done()
  },
  onExit: () => done(),
})

const started = await client.request<{ thread?: { id?: string } }>('thread/start', {
  cwd,
  approvalPolicy: 'never',
  sandbox: 'workspace-write',
  ...(process.env.PROBE_MODEL ? { model: process.env.PROBE_MODEL } : {}),
  config: { model_reasoning_summary: 'auto' },
})
await client.request('turn/start', {
  threadId: started.thread?.id,
  input: [
    {
      type: 'text',
      text:
        'Start the shell command `sleep 12 && echo finished` with a yield time of 2 seconds, so it keeps running in the background. ' +
        'Then poll it with write_stdin (empty input, 4 second yield) until it exits. ' +
        'Before every poll, write one short sentence to me saying it is still running. Finally say "done".',
    },
  ],
})
const timer = setTimeout(done, 240_000)
await finished
clearTimeout(timer)
await client.dispose()

const UNRECORDED = new Set(['userMessage', 'reasoning', 'agentMessage', 'imageView'])
const runs: string[][] = []
let run: string[] = []
for (const line of readFileSync(log, 'utf8').trim().split('\n')) {
  const { ms, dir, frame } = JSON.parse(line) as { ms: number; dir: string; frame: { method: string; params?: Record<string, unknown> } }
  const item = frame.params?.item as { type?: string; id?: string } | undefined
  const closes =
    dir === 'request' ||
    (frame.method === 'item/reasoning/summaryTextDelta' && !!frame.params?.delta) ||
    ((frame.method === 'item/started' || frame.method === 'item/completed') && !!item?.type && !UNRECORDED.has(item.type))
  if (closes) {
    if (run.length > 1) runs.push(run)
    run = []
  }
  if (frame.method === 'item/started' && item?.type === 'agentMessage') run.push(String(item.id))
  if (frame.method.endsWith('/delta') || frame.method.includes('Delta')) continue
  const tag = item ? ` ${item.type} ${item.id}` : frame.params?.itemId ? ` itemId=${String(frame.params.itemId)}` : ''
  console.log(`${String(ms).padStart(6)}ms ${dir.padEnd(12)} ${frame.method}${tag}`)
}
if (run.length > 1) runs.push(run)
console.log(`\nruns of agent messages with nothing recorded between them (their lengths): ${runs.length ? runs.map((r) => r.length).join(', ') : 'none'}`)
console.log(`frames: ${log}`)
process.exit(0)
