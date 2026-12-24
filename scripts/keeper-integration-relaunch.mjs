import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { alive, attachHere, familyOf, hostClient, request, sleep, status, waitFor } from './keeper-test-processes.mjs'
import { attachClient, check, log, newData, readyView, session, startKeeper, STEPS, tempDirs, toolResults, transcript } from './keeper-integration-harness.mjs'

const WITH_CLAUDE = process.argv.includes('--claude')
const CONTINUED = 'Centralu was updated during this turn'
const stoppedMark = (data) => existsSync(join(data, 'stopped.json')) && readFileSync(join(data, 'stopped.json'), 'utf8')
const hostLog = (data) => readFileSync(join(data, 'host.log'), 'utf8')

async function scenarioUpdate() {
  log('\nan update: the keeper stops the host for it and exits (#1895)')
  const data = newData()
  const sock = join(data, 'keeper.sock')
  const project = mkdtempSync('/tmp/ck-proj-')
  tempDirs.push(project)
  execFileSync('git', ['init', '-q'], { cwd: project })
  const k = startKeeper(data)
  let view = await readyView(sock)
  if (!check(view, 'the keeper brings the host up')) return
  const app = attachClient(sock)
  await app.first()
  check(await waitFor(async () => (await status(sock))?.stopsForUpdate === true, 10_000, 100), 'its host says it stops for an update')

  let host = await hostClient(view.status.port, view.status.token)
  const p = await host.call('projects.add', { path: project })
  const term = await host.call('terminal.create', { projectId: p.id, cols: 80, rows: 24 })
  await sleep(1500)
  await host.call('terminal.input', { terminalId: term.terminalId, data: 'echo T$((6*7))\n' })
  check(await waitFor(() => host.screen(term.terminalId).includes('T42'), 15_000), 'the terminal runs a command', host.screen(term.terminalId).slice(-300))
  const cmd = `node -e "let i=0;setInterval(()=>console.log('tick '+(i++)),300)"`
  await host.call('commands.run', { projectId: p.id, command: cmd })
  check(await waitFor(async () => (await host.call('commands.log', { projectId: p.id, command: cmd })).run?.history.includes('tick 3'), 15_000), 'the dev server prints')
  let claudeId = null
  if (WITH_CLAUDE) {
    const s = await host.call('agents.createSession', { projectId: p.id, cwd: project, tool: 'claude', model: 'haiku', permissionPreset: 'auto' })
    claudeId = s.id
    await host.call('agents.send', { sessionId: claudeId, text: STEPS(4) })
    check(await waitFor(() => toolResults(host, claudeId) >= 1, 90_000, 250), 'a claude turn is under way (first tool result)')
  }
  const before = familyOf([view.hostPid])
  check(before.length >= 3, `the host runs its terminal and dev server itself (${before.length - 1} processes under it)`)
  host.close()
  const here = await attachHere(sock)
  const stop = await request(sock, { op: 'stop', forUpdate: true }, 40_000)
  here.destroy()
  check(stop.ok, 'stop for an update is answered once the host is gone', JSON.stringify(stop))
  check(
    await waitFor(() => !alive(k.pid) && before.every((pid) => !alive(pid)), 10_000, 250),
    'the keeper, the host and every process the host started have ended',
    before.filter(alive).join(', '),
  )
  check(/asked to stop \(the keeper, for an update\)/.test(hostLog(data)), 'the host heard it on its stdin, for an update')
  check(!stoppedMark(data), 'and left no quit mark: a linked hub may start a host here')
  app.kill()

  log('\nthe relaunched window starts a keeper, as the shell would')
  const k2 = startKeeper(data)
  view = await readyView(sock)
  if (!check(view, 'the new keeper brings the host up')) return
  const app2 = attachClient(sock)
  await app2.first()
  host = await hostClient(view.status.port, view.status.token)
  const terms = await waitFor(async () => {
    const l = (await host.call('terminal.list', { projectId: p.id })).terminals.filter((x) => x.alive)
    return l.length >= 1 && l
  }, 15_000)
  check(terms, 'the open terminal is opened again', JSON.stringify(terms))
  const again = await waitFor(async () => {
    const l = (await host.call('commands.log', { projectId: p.id, command: cmd })).run
    return l?.running && l.history.includes('Started again after the update.') && l
  }, 15_000)
  check(again, 'the dev server is started again, and says so')
  if (claudeId) {
    const continued = await waitFor(async () => {
      const tr = await transcript(host, claudeId)
      const at = tr.lastIndexOf(CONTINUED)
      return at >= 0 && /DONE/.test(tr.slice(at)) && tr
    }, 180_000, 1000)
    check(continued, 'the cut claude turn is continued, says so, and ends', (await transcript(host, claudeId)).slice(-1200))
  }

  log('\na host crash ends what it started')
  let crashId = null
  if (WITH_CLAUDE) {
    const s = await host.call('agents.createSession', { projectId: p.id, cwd: project, tool: 'claude', model: 'haiku', permissionPreset: 'auto' })
    crashId = s.id
    await host.call('agents.send', { sessionId: crashId, text: STEPS(4) })
    check(await waitFor(() => toolResults(host, crashId) >= 1, 90_000, 250), 'a claude turn is under way')
  }
  const crashed = view.hostPid
  const own = familyOf([crashed]).filter((pid) => pid !== crashed)
  host.close()
  process.kill(crashed, 'SIGKILL')
  view = await readyView(sock, crashed)
  if (!check(view, 'the keeper restarts the crashed host')) return
  check(own.length >= 1 && (await waitFor(() => own.every((pid) => !alive(pid)), 15_000, 250)), `the ${own.length} processes it had started have ended with it`, own.filter(alive).join(', '))
  host = await hostClient(view.status.port, view.status.token)
  const left = (await host.call('terminal.list', { projectId: p.id })).terminals.filter((x) => x.alive)
  check(left.length === 0, 'its terminals are not reopened: only an update lists them', JSON.stringify(left))
  if (crashId) {
    const s = await waitFor(async () => {
      const x = await session(host, crashId)
      return x && x.state !== 'working' && !x.live && x
    }, 15_000, 250)
    check(s, 'the cut turn shows stopped, to continue by hand', JSON.stringify(await session(host, crashId)))
    check(!(await transcript(host, crashId)).includes(CONTINUED), 'and is not continued by itself')
  }

  log('\nbackground mode, no window attached')
  const set = await request(sock, { op: 'set_background', on: true })
  check(set.ok && set.background === true, 'background mode is turned on')
  await host.call('commands.run', { projectId: p.id, command: cmd })
  check(await waitFor(async () => (await host.call('commands.log', { projectId: p.id, command: cmd })).run?.running, 15_000), 'a dev server runs')
  host.close()
  app2.kill()
  await sleep(1500)
  const hostPid = view.hostPid
  const kids = familyOf([hostPid]).filter((pid) => pid !== hostPid)
  check(alive(k2.pid) && alive(hostPid) && kids.length >= 1, `the keeper, the host and its own children keep running (${kids.length} processes)`)

  log('\nquit completely')
  const pids = [hostPid, ...kids]
  const quit = await request(sock, { op: 'stop' })
  check(quit.ok, 'stop is accepted')
  const gone = await waitFor(() => !alive(k2.pid) && pids.every((pid) => !alive(pid)), 20_000, 250)
  check(gone, `stop ends the keeper, the host and its ${kids.length} children`, pids.filter(alive).map((pid) => `${pid} still alive`).join(', '))
  check(/asked to stop \(the keeper\)/.test(hostLog(data)), 'the host heard the stop on its stdin')
  check((stoppedMark(data) || '').includes('"quit"'), 'and noted that the person quit, for a linked hub (#1143)', String(stoppedMark(data)))
}

const startEnv = (pid) => spawnSync('ps', ['eww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? ''

async function scenarioReconnect() {
  log('\na window finds the next host after a crash, at its new address and token')
  const { createWebPlatform } = await tsImport('../packages/platform/src/web/index.ts', import.meta.url)
  const data = newData()
  const sock = join(data, 'keeper.sock')
  startKeeper(data)
  const view = await readyView(sock)
  if (!check(view, 'the keeper brings the host up')) return
  const env = startEnv(view.hostPid)
  check(env.includes('CC_HOST_TOKEN_ON_STDIN=1'), 'the host is told its token comes on stdin (#538)')
  check(!env.includes(view.status.token), 'and its start environment, which this user’s processes can read, does not hold it (#538)')

  const told = []
  let follow = () => {}
  const app = attachClient(sock, undefined, ({ view: { status: now } }) => {
    told.push(now.state)
    follow(now.state === 'ready' ? now : null)
  })
  await app.first()
  const platform = createWebPlatform({
    hostUrl: `ws://127.0.0.1:${view.status.port}`,
    token: view.status.token,
    onEndpointChange: (cb) => {
      follow = cb
      return () => {}
    },
  })
  const seen = []
  platform.events.onConnectionChange((state) => seen.push(state))
  check(await waitFor(() => seen.includes('connected'), 10_000), 'the window’s own client is connected')
  seen.length = 0
  told.length = 0
  process.kill(view.hostPid, 'SIGKILL')
  check(await waitFor(() => seen.includes('connected'), 30_000), 'after the host is killed it is connected again', seen.join(', '))
  check(told[0] === 'restarting' && told.at(-1) === 'ready', 'told first that the host is down, then where the next one is', told.join(', '))
  check(Array.isArray(await platform.projects.list()), 'and its calls are answered')
  const next = await status(sock)
  check(next.hostPid !== view.hostPid && next.status.token !== view.status.token, 'by another host, with a token of its own')
  const refused = await hostClient(next.status.port, view.status.token, 3000).then((c) => c.close(), () => true)
  check(refused, 'which does not take the token of the one before')
  await platform.dispose()
  app.kill()
}

export { scenarioReconnect, scenarioUpdate }
