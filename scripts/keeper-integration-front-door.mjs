import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostClient, sleep, status, waitFor } from './keeper-test-processes.mjs'
import { attachClient, bundleInfo, check, HOST_SRC, log, newData, ready, startKeeper } from './keeper-integration-harness.mjs'

function listening(pid) {
  const r = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' })
  return (r.stdout ?? '')
    .split('\n')
    .filter((l) => l.startsWith('n'))
    .map((l) => Number(l.split(':').pop()))
}

function startEnv(pid) {
  return spawnSync('ps', ['eww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout ?? ''
}

async function reconnect(port, token, limitMs = 40_000) {
  const end = Date.now() + limitMs
  for (;;) {
    try {
      return await hostClient(port, token, 15_000)
    } catch (e) {
      if (Date.now() > end) throw e
      await sleep(200)
    }
  }
}

async function scenarioFrontDoor() {
  log('\nthe front door, across a host restart')
  const data = newData()
  const sock = join(data, 'keeper.sock')
  startKeeper(data)
  const view = await waitFor(async () => {
    const v = await status(sock)
    return ready(v) && v
  }, 30_000)
  if (!check(view, 'the keeper brings the host up', readFileSync(join(data, 'keeper.log'), 'utf8').slice(-2000))) return
  const info = bundleInfo()
  const app = attachClient(sock, { commit: info.commit, builtAt: info.builtAt, hostDir: HOST_SRC })
  await app.first()
  const { port, token } = view.status
  const door = `ws://127.0.0.1:${port}`

  check(JSON.parse(readFileSync(join(data, 'keeper.json'), 'utf8')).frontDoor === door, 'keeper.json names the front door (and no token)')
  check(!listening(view.hostPid).includes(port) && listening(view.hostPid).length > 0, 'clients are given the front door, not the host’s own port', `door ${port}, host listens on ${listening(view.hostPid)}`)
  const env = startEnv(view.hostPid)
  check(env.includes(`CC_FRONT_DOOR=${door}`), 'the host is told the front door, which it gives the Codex bridge')
  check(!env.includes(token), 'the front door’s token is not in the host’s start environment, which this user’s processes can read (#538)')
  check(env.includes('CC_HOST_TOKEN_ON_STDIN=1'), 'the host is told its token comes on stdin (#538)')

  const c1 = await hostClient(port, token)
  process.kill(view.hostPid, 'SIGKILL')
  const closed = await Promise.race([c1.closedAt, sleep(15_000).then(() => null)])
  check(closed, 'a client connected through the door sees its connection end with the host')
  const next = await waitFor(async () => {
    const v = await status(sock)
    return ready(v) && v.hostPid !== view.hostPid && v
  }, 30_000)
  check(next && next.status.port === port && next.status.token !== token, 'the next host run is behind the same address, with a token of its own', JSON.stringify(next?.status?.port))
  const c2 = await reconnect(port, next?.status?.token).catch(() => null)
  check(c2, 'a client reconnecting to the same address with that token reaches it')
  check(!(await hostClient(port, token).catch(() => null)), 'the token of the host before it is refused')
  c2?.close?.()
  app.kill()
}

export { scenarioFrontDoor }
