import { openClaudeProbe } from './claude-probe-kit.mjs'

const FG = process.argv.includes('--fg')

const prompt = FG
  ? 'Call the Agent tool exactly once (subagent_type "general-purpose", description "probe fg", run_in_background false) ' +
    'with this prompt: "Run the Bash command `echo sub-one`, then the Bash command `echo sub-two`, then reply with one sentence saying you are done." ' +
    'After it returns, write two sentences about rivers. Do nothing else.'
  : 'First call the Agent tool exactly once (subagent_type "general-purpose", description "probe bg", run_in_background true) ' +
    'with this prompt: "Run the Bash command `sleep 3; echo sub-one`, then the Bash command `echo sub-two`, then reply with one sentence saying you are done." ' +
    'Then, without waiting for it, write a 120-word paragraph about rivers. When the agent later reports back, reply with one short sentence. Do nothing else.'

const { cwd, q, end } = openClaudeProbe({ prefix: 'cc-subagent-', prompt, allow: /^(sleep 3; )?echo sub-/, partial: true })

const t0 = Date.now()
const ms = () => String(Date.now() - t0).padStart(6)
let deltaRun: { parent: string; n: number; chars: number } | null = null
const flushDeltas = () => {
  if (deltaRun) console.log(`${ms()} stream_event text_delta ×${deltaRun.n} (${deltaRun.chars} chars) parent=${deltaRun.parent}`)
  deltaRun = null
}
let results = 0
let notified = false
const timer = setTimeout(() => {
  console.log('!! timed out')
  end()
  process.exit(1)
}, 240_000)

for await (const msg of q) {
  const m = msg as Record<string, unknown>
  const parent = m.parent_tool_use_id === undefined ? '(none)' : String(m.parent_tool_use_id)
  if (m.type === 'stream_event') {
    const e = m.event as Record<string, unknown>
    const d = e.delta as Record<string, unknown> | undefined
    if (e.type === 'content_block_delta' && d?.type === 'text_delta') {
      if (deltaRun && deltaRun.parent !== parent) flushDeltas()
      deltaRun ??= { parent, n: 0, chars: 0 }
      deltaRun.n++
      deltaRun.chars += String(d.text).length
      continue
    }
    flushDeltas()
    console.log(`${ms()} stream_event ${String(e.type)}${d ? `/${String(d.type)}` : ''} parent=${parent}`)
    continue
  }
  flushDeltas()
  if (m.type === 'assistant') {
    const content = ((m.message as Record<string, unknown>).content ?? []) as Record<string, unknown>[]
    const blocks = content.map((b) =>
      b.type === 'text' ? `text(${String(b.text).length} chars: ${JSON.stringify(String(b.text).slice(0, 60))})`
      : b.type === 'tool_use' ? `tool_use(${String(b.name)} ${String(b.id)} ${JSON.stringify(b.input).slice(0, 120)})`
      : String(b.type),
    )
    console.log(`${ms()} assistant parent=${parent} [${blocks.join(', ')}]`)
  } else if (m.type === 'user') {
    const c = (m.message as Record<string, unknown>).content
    const blocks = Array.isArray(c)
      ? (c as Record<string, unknown>[]).map((b) =>
          b.type === 'tool_result' ? `tool_result(${String(b.tool_use_id)} ${JSON.stringify(b.content).slice(0, 100)})` : String(b.type),
        )
      : [`string(${JSON.stringify(String(c).slice(0, 100))})`]
    const extra = ['isSynthetic', 'isReplay', 'origin', 'subagent_type', 'task_description']
      .filter((k) => m[k] !== undefined)
      .map((k) => `${k}=${JSON.stringify(m[k])}`)
    const tur = m.tool_use_result === undefined ? '' : ` tool_use_result=${JSON.stringify(m.tool_use_result).slice(0, 200)}`
    console.log(`${ms()} user parent=${parent} ${extra.join(' ')} [${blocks.join(', ')}]${tur}`)
  } else if (m.type === 'system') {
    const keys = Object.keys(m).filter((k) => !['type', 'subtype', 'uuid', 'session_id'].includes(k))
    const pick = Object.fromEntries(keys.map((k) => [k, typeof m[k] === 'string' ? String(m[k]).slice(0, 120) : m[k]]))
    if (m.subtype === 'init') console.log(`${ms()} system/init`)
    else console.log(`${ms()} system/${String(m.subtype)} ${JSON.stringify(pick).slice(0, 400)}`)
    if (m.subtype === 'task_notification') notified = true
  } else if (m.type === 'result') {
    results++
    console.log(`${ms()} result/${String(m.subtype)} parent=${parent}`)
    if (FG || notified) break
  } else {
    console.log(`${ms()} ${String(m.type)} ${JSON.stringify(m).slice(0, 200)}`)
  }
}
clearTimeout(timer)
end()
console.log(`\nresult ${results} item(s) · cwd ${cwd}`)
process.exit(0)
