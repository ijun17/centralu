import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from '../dev-services/store.js'
import { storeRunLedger } from './miniapp-run-ledger.js'
import { redactor } from './process/secrets.js'
import { RunRow } from './rules/runs.js'

const KEPT = 10_000
const SECRET = 'tok-9f8e7d6c5b4a'

let store: Store

beforeEach(() => {
  store = new Store()
})
afterEach(() => store.close())

function failedRun(args: unknown, text: string) {
  const ledger = storeRunLedger(store)
  const head = { id: 'run-1', projectId: null, appId: 'notes', kind: 'tool', tool: 'save', callerKind: 'view', callerSessionId: null, parentRunId: null, createdAt: 1 } as const
  new RunRow(ledger, head, args, redactor({ KEY: SECRET })).close('error', text, { content: [{ type: 'text', text }], isError: true })
  return ledger.list(null, 'notes', 10)[0]!
}

const cut = (whole: string) => `${whole.slice(0, KEPT)}\n… (${(whole.length - KEPT).toLocaleString('en-US')} more characters cut)`

describe('what the store keeps of a failed call', () => {
  it('is the start of its arguments, its result and its error, each with how much was cut', () => {
    const text = 'y'.repeat(50_000)
    const { failure, error } = failedRun({ body: text }, text)
    expect(error).toBe(cut(text))
    expect(failure).toEqual({
      args: cut(JSON.stringify({ body: text })),
      result: cut(JSON.stringify({ content: [{ type: 'text', text }], isError: true })),
    })
  })

  it('is all of them up to the bound', () => {
    const body = 'y'.repeat(KEPT - '{"body":""}'.length)
    expect(failedRun({ body }, 'no')).toMatchObject({
      error: 'no',
      failure: { args: JSON.stringify({ body }), result: '{"content":[{"type":"text","text":"no"}],"isError":true}' },
    })
  })

  it('holds no part of a secret that lies across the cut', () => {
    const text = `${'y'.repeat(KEPT - 50)}${`${SECRET} `.repeat(20)}`
    expect(JSON.stringify(failedRun({ body: text }, text))).not.toContain(SECRET.slice(0, 4))
  })
})
