import type { NormalizedEvent } from '@cc/protocol/client'
import { LIVE_OUTPUT_CHARS } from '../transcript.js'

type OutputDelta = Extract<NormalizedEvent, { type: 'tool_output_delta' }>

export function framedOutput(
  dispatch: (e: NormalizedEvent, id?: string) => void,
  nextFrame: (run: () => void) => void,
): (e: NormalizedEvent, id?: string) => void {
  const held = new Map<string, { e: OutputDelta; id?: string }>()
  let asked = false
  const flush = () => {
    asked = false
    const due = [...held.values()]
    held.clear()
    for (const d of due) dispatch(d.e, d.id)
  }
  return (e, id) => {
    if (e.type !== 'tool_output_delta') {
      if (held.size > 0) flush()
      dispatch(e, id)
      return
    }
    const key = `${e.sessionId}\n${e.callId}`
    const was = held.get(key)?.e
    held.set(key, { e: was ? { ...e, text: (was.text + e.text).slice(-LIVE_OUTPUT_CHARS) } : e, id })
    if (!asked) {
      asked = true
      nextFrame(flush)
    }
  }
}
