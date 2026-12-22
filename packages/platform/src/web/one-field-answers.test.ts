import { expect, it } from 'vitest'
import type { Platform } from '../ports/index.js'
import { createWebPlatform } from './index.js'
import { RecordingSocket } from './recording-socket.test-helpers.js'

const ACTIVITY = { working: 1, approvals: 0, questions: 0, background: 0, terminals: 0, commandRuns: 0 }
const TERMINAL = { terminalId: 't1', cwd: '/p', title: 'Terminal 1', history: '$ ', alive: true }
const RUN = { command: 'pnpm dev', runId: 'r1', running: true, exitCode: null, startedAt: 1 }

const ANSWERS: [method: string, ask: (p: Platform) => Promise<unknown>, params: object, result: object, read: unknown][] = [
  ['terminal.list', (p) => p.terminal.list('p1'), { projectId: 'p1' }, { terminals: [TERMINAL] }, [TERMINAL]],
  ['commands.state', (p) => p.commands.state('p1'), { projectId: 'p1' }, { runs: [RUN] }, [RUN]],
  ['commands.log', (p) => p.commands.log('p1', 'pnpm dev'), { projectId: 'p1', command: 'pnpm dev' }, { run: { ...RUN, history: 'up' } }, { ...RUN, history: 'up' }],
  ['machines.activity', (p) => p.machines.activity('box'), { machineId: 'box' }, { activity: ACTIVITY }, ACTIVITY],
  ['machines.hubAuto', (p) => p.machines.hubAuto('box', false), { machineId: 'box', allowed: false }, { state: 'off' }, 'off'],
  ['reports.preview', (p) => p.reports.preview('r1', 'box'), { id: 'r1', machine: 'box' }, { png: 'AAAA' }, 'AAAA'],
  ['reports.savePreview', (p) => p.reports.savePreview('r1', 1, 'AAAA'), { id: 'r1', modifiedAt: 1, png: 'AAAA' }, { saved: false }, false],
]

it.each(ANSWERS)('%s reads the one field its answer holds', async (method, ask, params, result, read) => {
  const p = createWebPlatform({ token: 't', WebSocketImpl: RecordingSocket as unknown as typeof WebSocket })
  const socket = RecordingSocket.last!
  socket.ready()
  const answer = ask(p)
  await new Promise((r) => setTimeout(r, 0))
  const call = socket.sent.at(-1)!
  expect(call).toMatchObject({ method, params })
  socket.receive({ kind: 'res', id: call.id, ok: true, result })
  await expect(answer).resolves.toEqual(read)
  await p.dispose()
})
