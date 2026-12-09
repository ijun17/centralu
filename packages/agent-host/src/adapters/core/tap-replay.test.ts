import { describe, expect, it, vi } from 'vitest'
import { PermissionPreset, type NormalizedEvent } from '@cc/protocol'
import { openCodeProfile } from '../opencode/index.js'
import { AcpAdapter } from '../acp/adapter.js'
import type { FrameRecorder } from '../frames/recorder.js'
import { loadRecording, replaySpawner } from '../frames/replay.test-helpers.js'
import { drive, SCENARIOS } from '../frames/scenarios.test-helpers.js'

/**
 * ACP records through the process tap, not its connection (docs/plans/session-core.md §6.1): a real recording replayed with
 * recording on yields a recording of the same frames in the same order, and the same events as with it off.
 */
class ReplayAdapter extends AcpAdapter {
  readonly tool = 'replay'
}

type Entry = { dir: 'in' | 'out' | 'exit'; line: string }
let recording = false
const recorded: Entry[] = []
/** Called on each exit the tap records: a peer's exit comes after the scenario ends */
let exited = () => {}
const recorder: FrameRecorder = {
  frame: (dir, line) => recorded.push({ dir, line }),
  exit: () => {
    recorded.push({ dir: 'exit', line: '' })
    exited()
  },
}
vi.mock('../frames/recorder.js', () => ({ frameRecorder: () => (recording ? recorder : undefined) }))

const TOOL = 'opencode-1.19.4'

async function play(name: string, record: boolean) {
  recording = record
  recorded.length = 0
  const rec = loadRecording(`${import.meta.dirname}/../acp/recordings/${TOOL}/${name}.jsonl`)
  const { spawn, state, peers } = replaySpawner(rec)
  const version = async () => String(rec.header.version)
  const profile = { ...openCodeProfile({ version }), launch: async () => ({ command: 'opencode', args: ['acp'] }), installedVersion: version }
  // Driven under the preset it was recorded with, as the ACP replay does
  const preset = PermissionPreset.safeParse(rec.header.preset)
  const scenario = { ...SCENARIOS.find((s) => s.name === name)!, ...(preset.success ? { preset: preset.data } : {}) }
  const events: NormalizedEvent[] = await drive(new ReplayAdapter(profile, spawn, 60_000), scenario, '/work', 'tap-replay', 0, () => peers.at(-1)?.kill('SIGKILL'), { replay: state })
  // The recording's exits, once the tap has recorded them
  const exits = () => recorded.filter((e) => e.dir === 'exit').length
  const want = rec.frames.filter((f) => f.dir === 'exit').length
  if (record && exits() < want) await new Promise<void>((resolve) => (exited = () => exits() >= want && resolve()))
  return { rec, events, problems: state.problems }
}

/** A frame's kind, for what differs between runs (the adapter's own request ids): its method, else that it answers */
const kind = (m: unknown): string => (typeof m === 'object' && m !== null && 'method' in m && typeof m.method === 'string' ? m.method : 'answer')
const withoutId = (m: unknown): unknown => (typeof m === 'object' && m !== null ? Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'id')) : m)
/** The per-run random request id prefix is the one thing that may differ between two runs */
const stable = (events: NormalizedEvent[]): unknown => JSON.parse(JSON.stringify(events).replace(/acp-req-[0-9a-f]+-/g, 'acp-req-'))

describe('a recorded replay through the tap', () => {
  for (const name of ['basic', 'approval', 'interrupt']) {
    it(`${name}: records the frames the recording holds, in order, and changes no event`, async () => {
      const plain = await play(name, false)
      expect(recorded).toEqual([])
      const taped = await play(name, true)
      expect(taped.problems).toEqual([])
      const frames = recorded.filter((e) => e.dir !== 'exit')
      const want = taped.rec.frames.filter((f) => f.dir !== 'exit')
      expect(frames.map((e) => e.dir)).toEqual(want.map((f) => f.dir))
      expect(frames.map((e) => kind(JSON.parse(e.line)))).toEqual(want.map((f) => kind(f.msg)))
      // Every incoming frame is the recorded one once parsed (an answer carries the adapter's own id, which differs per run)
      expect(frames.filter((e) => e.dir === 'in').map((e) => withoutId(JSON.parse(e.line)))).toEqual(want.filter((f) => f.dir === 'in').map((f) => withoutId(f.msg)))
      // A killed peer's exit is reported after the recording ended: at least the recorded ones are there
      expect(recorded.filter((e) => e.dir === 'exit').length).toBeGreaterThanOrEqual(taped.rec.frames.filter((f) => f.dir === 'exit').length)
      expect(stable(taped.events)).toEqual(stable(plain.events))
    })
  }
})
