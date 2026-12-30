import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolSetup } from '@cc/protocol'
import { eventually, SLOW } from '../../../../../tooling/test-timing.js'
import { alive } from '../../process.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { stopSignIns } from '../../tool-sign-ins.js'
import { killLeftovers } from '../fake-agent-cli.test-helpers.js'
import { fakeOpenCode, type FakeOpenCode } from './fake-opencode.test-helpers.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })

const cli = vi.hoisted(() => ({ launch: { command: '', args: [] as string[] } }))
const offeredWithin = vi.hoisted(() => ({ ms: 0 }))
vi.mock('../../env-path.js', async (original) => ({ ...(await original<object>()), whichTool: () => 'opencode' }))
vi.mock('../../tool-launch.js', async (original) => ({ ...(await original<object>()), launchFor: () => cli.launch }))

vi.mock('./server.js', async (original) => ({
  ...(await original<object>()),
  get START_MS() {
    return offeredWithin.ms
  },
}))

const { openCodeProfile } = await import('./index.js')

let dir = ''
let fake: FakeOpenCode
beforeEach(() => {
  dir = tempRoot('opencode-sign-in-')
  offeredWithin.ms = 30_000
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  killLeftovers(fake.servers())
  await removeTree(dir)
})

function openCode(how?: Parameters<typeof fakeOpenCode>[1]) {
  fake = fakeOpenCode(dir, how)
  fake.say('version', '2.7.0')
  cli.launch = fake.launch
  const { setup, detect } = openCodeProfile()
  if (!setup) throw new Error('OpenCode has no sign-in')
  const told: ToolSetup[] = []
  const ended = new Promise<ToolSetup>((resolve) =>
    setup.onChange((now) => {
      told.push(now)
      if (now.state !== 'signing_in') resolve(now)
    }),
  )
  return { setup, detect, told, ended }
}

describe('signing in to a provider of OpenCode over its own server', () => {
  it.each([
    ['openai', { methodID: 'chatgpt-headless' }, { url: 'https://auth.openai.com/codex/device', code: 'KFOO-XFHE9' }],
    ['github-copilot', { methodID: 'device', answer: { deploymentType: 'github.com' } }, { url: 'https://github.com/login/device', code: '1BCB-B18C' }],
    ['xai', { methodID: 'device' }, { url: 'https://accounts.x.ai/oauth2/device?user_code=K7XV-H399', code: 'K7XV-H399' }],
  ])('%s: shows its page and code, waits for the approval, and leaves no server', async (way, sent, waiting) => {
    const { setup, ended } = openCode()
    setup.signIn(way)
    await eventually(() => setup.current().waiting !== undefined)
    expect(setup.current()).toMatchObject({ state: 'signing_in', signIn: 'none', waiting })
    fake.say('end', '{"status":"complete"}')
    expect(await ended).toMatchObject({ state: 'ready', signIn: 'none' })
    expect(setup.current()).not.toHaveProperty('failure')
    expect({ running: fake.servers().map(alive), ran: fake.ran(), asked: fake.asked() }).toEqual({ running: [false], ran: ['serve --stdio --port 0'], asked: [way, sent] })
  })

  it('is in the list as soon as it ended, not only after the minute the list is kept for', async () => {
    const { setup, ended, detect } = openCode()
    expect((await detect()).detail).not.toContain('signed in')
    setup.signIn('xai')
    await eventually(() => setup.current().waiting !== undefined)
    fake.say('credentials', JSON.stringify([{ id: 'cred_1', integrationID: 'xai', value: { type: 'oauth' } }]))
    fake.say('end', '{"status":"complete"}')
    await ended
    expect((await detect()).detail).toContain('signed in to SuperGrok')
  })

  it.each(['openai', 'github-copilot', 'xai'])('%s: starts no way it does not know to give a code, also when a version offers no other', async (id) => {
    const { setup, ended } = openCode({ offered: [{ id, methods: [{ id: 'chatgpt-browser' }, {}] }] })
    offeredWithin.ms = 500
    setup.signIn(id)
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'this version of OpenCode does not offer it with a code' })
    expect(() => fake.asked()).toThrow('ENOENT')
  })

  it('says so of a version that no longer knows where to ask for its ways', async () => {
    const { setup, ended } = openCode()
    fake.say('gone', '/api/integration')
    offeredWithin.ms = 500
    setup.signIn('xai')
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'this version of OpenCode does not offer it with a code' })
  })

  it.each([
    ['a page of another host', { url: 'https://auth.openai.com.example.com/device', instructions: 'Enter code: KFOO-XFHE9' }],
    ['no code', { url: 'https://auth.openai.com/oauth/authorize', instructions: 'Complete authorization in your browser.' }],
  ])('shows nothing for %s', async (_what, openai) => {
    const { setup, told, ended } = openCode({ pages: { openai } })
    setup.signIn('openai')
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'OpenCode gave no code to sign in with' })
    expect(told.some((s) => s.waiting)).toBe(false)
  })

  it.each([
    ['its reason', '{"status":"failed","message":"The code was not approved"}', 'The code was not approved'],
    ['that it did not finish', '{"status":"expired"}', 'OpenCode did not finish the sign-in'],
  ])('a sign-in that is refused says %s, and OpenCode stays usable', async (_what, end, message) => {
    const { setup, ended } = openCode()
    fake.say('end', end)
    setup.signIn('xai')
    expect(await ended).toMatchObject({ state: 'ready', failure: { reason: 'failed', message } })
  })

  it('leaves no server once the host has stopped its sign-ins', async () => {
    const { setup } = openCode()
    setup.signIn('openai')
    await eventually(() => setup.current().waiting !== undefined)
    expect(fake.servers().map(alive)).toEqual([true])
    await stopSignIns(new Map([['opencode', { setup }]]))
    expect(fake.servers().map(alive)).toEqual([false])
  })
})
