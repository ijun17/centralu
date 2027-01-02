import { shippedPath } from '../../os.js'
import { realOs } from '../../os/real.js'

const SCRIPTED = `
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
const args = process.argv.slice(2)
const kept = args[args.indexOf('--session') + 1]
const words = args.at(-1)
mkdirSync(dirname(kept), { recursive: true })
appendFileSync(kept, words + '\\n')
if (/^(Write a story|Keep working)/.test(words)) {
  process.stdout.write('pid ' + process.pid + ' ')
  setInterval(() => process.stdout.write('more '), 50)
} else if (words.startsWith('Which word')) console.log(/word-\\w+/.exec(readFileSync(kept, 'utf8'))[0])
else console.log(/word-\\w+/.exec(words)?.[0] ?? 'ok')
`

export function guideExample(dir: string): string {
  const { files, paths, env } = realOs()
  const at = (name: string) => paths.path.join(dir, 'my agents', name)
  const guide = files.readFileSync(shippedPath([new URL('../../../../../docs/own-agents.md', import.meta.url)], 'no guide'), 'utf8')
  files.mkdirSync(at(''), { recursive: true })
  files.writeFileSync(at('my-agent.mjs'), /```js\r?\n([\s\S]*?)```/.exec(guide)![1]!)
  files.writeFileSync(at('scripted.mjs'), SCRIPTED)
  return [env.execPath, at('my-agent.mjs'), env.execPath, at('scripted.mjs')].map((word) => `"${word}"`).join(' ')
}

const GATED = `
import { existsSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const [model, gate] = process.argv.slice(2)
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
const open = (then) => (!gate || existsSync(gate + '.open') ? then() : setTimeout(() => open(then), 20))
if (gate) writeFileSync(gate, String(process.pid))
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  if (method === 'initialize') open(() => say(id, { protocolVersion: 1, agentCapabilities: {} }))
  else if (method === 'session/new') say(id, { sessionId: 'one', configOptions: [{ id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: model, options: [{ value: model, name: model }] }] })
  else if (id !== undefined) say(id, { stopReason: 'end_turn' })
})
`

export function gatedAgent(dir: string): (model: string, gate?: string) => string {
  const { files, paths, env } = realOs()
  const program = paths.path.join(dir, 'gated.mjs')
  files.writeFileSync(program, GATED)
  return (model, gate) => [env.execPath, program, model, ...(gate ? [gate] : [])].map((word) => `"${word}"`).join(' ')
}
