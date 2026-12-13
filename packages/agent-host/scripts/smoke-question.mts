import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openHost, removeTemp, type Json } from './host-client.mjs'

const cwd = mkdtempSync(join(tmpdir(), 'cc-q-'))
writeFileSync(join(cwd, 'README.md'), '# Target\n')

const data = mkdtempSync(join(tmpdir(), 'cc-q-data-'))
const client = await openHost({ env: { CC_DATA_DIR: data } })
const { events, call: rpc, next } = client
const waitFor = (pred: (e: Json) => boolean, ms: number, from?: number) => next(pred, 'event', ms, from).then(() => true, () => false)

const project = await rpc('projects.add', { path: cwd })
const s = await rpc('agents.createSession', { projectId: project.id, cwd, tool: 'claude', permissionPreset: 'ask' })

await rpc('agents.send', {
  sessionId: s.id,
  text: 'Ask me a question with the AskUserQuestion tool: "What should I eat for lunch?" The options are "Sushi" and "Ramen". Only call the tool.',
})

const got = await waitFor((e) => e.sessionId === s.id && e.type === 'question_request', 150000)
const req = events.find((e) => e.sessionId === s.id && e.type === 'question_request')
console.log(`\n  did the options make it to the screen ${got ? '✅' : '❌'}`)
if (!got || !req) { await client.stop(); removeTemp(data); process.exit(1) }

const q = req.questions[0]
console.log(`  question: ${q.question}`)
console.log(`  options: ${q.options.map((o: Json) => `${o.label}(${o.description})`).join(' · ')}`)
const intact = q.options.every((o: Json) => typeof o.description === 'string' && !o.description.endsWith('…'))
console.log(`  option descriptions not truncated ${intact && q.options.length >= 2 ? '✅' : '❌'}`)

const mark = events.length
await rpc('agents.answerQuestion', {
  sessionId: s.id,
  requestId: req.requestId,
  answers: [{ question: q.question, answers: ['Ramen'] }],
})

await waitFor((e) => e.sessionId === s.id && e.type === 'turn_complete', 150000, mark)
const said = events.slice(mark).filter((e) => e.sessionId === s.id && e.type === 'message_delta').map((e) => e.text).join('')
console.log(`\n── What the model said after getting the answer ──\n${said.trim().slice(0, 300)}\n`)

const knew = said.includes('Ramen')
const cleared = events.some((e) => e.sessionId === s.id && e.type === 'question_resolved')
console.log(`  did the card clear ${cleared ? '✅' : '❌'}`)
console.log(`  does the model know the chosen answer ${knew ? '✅' : '❌'}`)

let toldUs = false
try {
  await rpc('agents.answerQuestion', { sessionId: s.id, requestId: 'q-does-not-exist', answers: [] })
} catch (e) {
  toldUs = String((e as Error).message).includes('already gone')
}
console.log(`  does it tell us when we answer a question that has disappeared ${toldUs ? '✅' : '❌'}`)

await client.stop()
removeTemp(data)
const ok = got && intact && knew && cleared && toldUs
console.log(ok ? '\n✅ PASS — the options were rendered and the answer made it back to the model' : '\n❌ check failed')
process.exit(ok ? 0 : 1)
