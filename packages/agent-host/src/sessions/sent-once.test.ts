import { expect, it, vi } from 'vitest'
import { newInputId } from '@cc/protocol'
import { TurnInputs, type TurnInputsHost, type TurnInputsOwn } from './turn-inputs.js'
import { modulesOver } from './other-modules.test-helpers.js'

function sending() {
  const rows: { seq: number; payload: unknown }[] = []
  const store = { messages: { loadUserRowsFrom: (_: string, after: number) => rows.filter((r) => r.seq > after) } }
  const under: { arrives(): void; fails(e: Error): void }[] = []
  const deliver = vi.fn((_: string, text: string, given: { inputId?: string }) => new Promise<void>((resolve, reject) => under.push({
    arrives: () => {
      rows.push({ seq: rows.length + 1, payload: { text, inputId: given.inputId } })
      resolve()
    },
    fails: reject,
  })))
  const inputs = new TurnInputs({ store } as unknown as TurnInputsHost, () => ({ events: { deliver } }) as unknown as TurnInputsOwn, modulesOver({}))
  return { inputs, under, deliver }
}

it('a second send of an id joins the first while that is under way, and does nothing once it is stored (#3309)', async () => {
  const { inputs, under, deliver } = sending()
  const as = { id: newInputId(), after: 0 }
  const both = [inputs.send('s1', 'go', undefined, as), inputs.send('s1', 'go', undefined, as)]
  expect(deliver).toHaveBeenCalledTimes(1)
  under[0]!.arrives()
  await Promise.all(both)
  await inputs.send('s1', 'go', undefined, as)
  expect(deliver).toHaveBeenCalledTimes(1)
})

it('one id sent to two sessions at once goes to both (#3309)', () => {
  const { inputs, deliver } = sending()
  const as = { id: newInputId(), after: 0 }
  void inputs.send('s1', 'go', undefined, as)
  void inputs.send('s2', 'go', undefined, as)
  expect(deliver.mock.calls.map(([to]) => to)).toEqual(['s1', 's2'])
})

it('a send that failed before it was stored can be sent again under its id (#3309)', async () => {
  const { inputs, under, deliver } = sending()
  const as = { id: newInputId(), after: 0 }
  const first = inputs.send('s1', 'go', undefined, as)
  under[0]!.fails(new Error('Could not resume'))
  await expect(first).rejects.toThrow('Could not resume')
  expect(await inputs.sent({ sessionId: 's1', ...as })).toEqual({ seq: null })
  void inputs.send('s1', 'go', undefined, as)
  expect(deliver).toHaveBeenCalledTimes(2)
})

it.each([true, false])('whether the host has a message is answered only once its send is over (arrives: %s) (#3309)', async (arrives) => {
  const { inputs, under } = sending()
  const as = { id: newInputId(), after: 0 }
  void inputs.send('s1', 'go', undefined, as).catch(() => {})
  let answer: number | null | undefined
  const asked = inputs.sent({ sessionId: 's1', ...as }).then(({ seq }) => (answer = seq))
  await new Promise((r) => setImmediate(r))
  expect(answer).toBeUndefined()
  if (arrives) under[0]!.arrives()
  else under[0]!.fails(new Error('Could not resume'))
  await asked
  expect(answer).toBe(arrives ? 1 : null)
})
