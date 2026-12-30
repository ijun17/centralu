import { describe, expect, it, vi } from 'vitest'
import { type NormalizedEvent } from '@cc/protocol'
import { openCodeProfile } from '../opencode/index.js'
import { AcpAdapter } from '../acp/adapter.js'
import type { FrameRecorder } from '../frames/recorder.js'
import { loadRecording, replaySpawner } from '../frames/replay.test-helpers.js'
import { drive, SCENARIOS } from '../frames/scenarios.test-helpers.js'

class ReplayAdapter extends AcpAdapter {
  readonly tool = 'replay'
}

type Entry = { dir: 'in' | 'out' | 'stderr' | 'exit'; line: string }
let recording = false
const recorded: Entry[] = []
let exited = () => {}
const recorder: FrameRecorder = {
  frame: (dir, line) => recorded.push({ dir, line }),
  exit: () => {
    recorded.push({ dir: 'exit', line: '' })
    exited()
  },
}
vi.mock('../frames/recorder.js', () => ({ frameRecorder: () => (recording ? recorder : undefined) }))

const TOOL = 'opencode-2.7.0'

async function play(name: string, record: boolean) {
  recording = record
  recorded.length = 0
  const rec = loadRecording(`${import.meta.dirname}/../acp/recordings/${TOOL}/${name}.jsonl`)
  const { spawn, state, peers } = replaySpawner(rec)
  const version = async () => String(rec.header.version)
  const profile = { ...openCodeProfile({ version }), launch: async () => ({ command: 'opencode', args: ['acp'] }), installedVersion: version }
  const scenario = SCENARIOS.find((s) => s.name === name)!
  const events: NormalizedEvent[] = await drive(new ReplayAdapter(profile, spawn, 60_000), scenario, '/work', 'tap-replay', 0, () => peers.at(-1)?.kill('SIGKILL'), { replay: state })
  const exits = () => recorded.filter((e) => e.dir === 'exit').length
  const want = rec.frames.filter((f) => f.dir === 'exit').length
  if (record && exits() < want) await new Promise<void>((resolve) => (exited = () => exits() >= want && resolve()))
  return { rec, events, problems: state.problems }
}

const kind = (m: unknown): string => (typeof m === 'object' && m !== null && 'method' in m && typeof m.method === 'string' ? m.method : 'answer')
const withoutId = (m: unknown): unknown => (typeof m === 'object' && m !== null ? Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'id')) : m)
const stable = (events: NormalizedEvent[]): unknown => JSON.parse(JSON.stringify(events).replace(/acp-req-[0-9a-f]+-/g, 'acp-req-'))

describe('a recorded replay through the tap', () => {
  for (const name of ['basic', 'files', 'interrupt']) {
    it(`${name}: records the frames the recording holds, in order, and changes no event`, async () => {
      const plain = await play(name, false)
      expect(recorded).toEqual([])
      const taped = await play(name, true)
      expect(taped.problems).toEqual([])
      const frames = recorded.filter((e) => e.dir === 'in' || e.dir === 'out')
      const want = taped.rec.frames.filter((f) => f.dir === 'in' || f.dir === 'out')
      expect(recorded.flatMap((e) => (e.dir === 'stderr' ? [e.line] : []))).toEqual(taped.rec.frames.flatMap((f) => (f.dir === 'log' ? [f.msg?.line] : [])))
      expect(frames.map((e) => e.dir)).toEqual(want.map((f) => f.dir))
      expect(frames.map((e) => kind(JSON.parse(e.line)))).toEqual(want.map((f) => kind(f.msg)))
      expect(frames.filter((e) => e.dir === 'in').map((e) => withoutId(JSON.parse(e.line)))).toEqual(want.filter((f) => f.dir === 'in').map((f) => withoutId(f.msg)))
      expect(recorded.filter((e) => e.dir === 'exit').length).toBeGreaterThanOrEqual(taped.rec.frames.filter((f) => f.dir === 'exit').length)
      expect(stable(taped.events)).toEqual(stable(plain.events))
    })
  }
})
