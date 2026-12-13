import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostExit, openHost } from './host-client.mjs'

const DB = join(mkdtempSync(join(tmpdir(), 'cc-resume-')), 'store.db')
const CWD = mkdtempSync(join(tmpdir(), 'cc-resume-cwd-'))
const log = (...a) => console.log('[resume]', ...a)

const textOf = (events) =>
  events.filter((e) => e.type === 'message_delta').map((e) => e.text).join('')

let failures = 0
const check = (ok, label, extra = '') => {
  log(`${ok ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`)
  if (!ok) failures++
}

const c1 = await openHost({ db: DB })
const project = await c1.call('projects.add', { path: CWD })
const session = await c1.call('agents.createSession', {
  projectId: project.id, cwd: CWD, tool: 'claude', model: 'haiku', permissionPreset: 'ask',
  initialPrompt: 'Remember this codeword: PLUM. Reply with only: OK',
})
await c1.next((e) => e.type === 'turn_complete', 'turn end')
log('first response:', JSON.stringify(textOf(c1.events).trim().slice(0, 60)))

const afterFirstTurn = (await c1.call('sessions.list', {})).find((s) => s.id === session.id)
check(!!afterFirstTurn?.externalId, 'the resume identifier is saved after the first turn', afterFirstTurn?.externalId ?? 'none')

c1.ws.close()
c1.host.kill('SIGTERM')
await hostExit(c1.host)
log('host shut down — the process is gone, only the record remains')

const c2 = await openHost({ db: DB })

const restored = await c2.call('sessions.list', {})
const target = restored.find((s) => s.id === session.id)
check(!!target, 'the session remains in the list even after a restart')
check(target?.live === false, 'shown as live=false since there is no process', `live=${target?.live}`)

const broken = await c2.call('agents.resumeSession', { sessionId: 'no-such-session' }).catch((e) => e)
check(broken instanceof Error, 'S6 resuming a nonexistent session reports an error', broken?.message?.slice(0, 40))

const res = await c2.call('agents.resumeSession', { sessionId: session.id })
check(res.resumed === true, 'S5 resume succeeded', res.reason ?? '')

if (res.resumed) {
  await c2.call('agents.send', { sessionId: session.id, text: 'What was the codeword? Reply with only that word.' })
  await c2.next((e) => e.type === 'turn_complete', 'turn end')
  const answer = textOf(c2.events).trim()
  log('second response:', JSON.stringify(answer.slice(0, 60)))
  check(/PLUM/i.test(answer), 'S5 resumed session remembers earlier context', answer.slice(0, 40))
}

c2.ws.close()
c2.host.kill('SIGTERM')
log(failures === 0 ? 'all passed' : `${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
