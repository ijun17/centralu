import { centralu, z } from './runtime/centralu-app-runtime.mjs'
import { setItemFields } from './board-tools.mjs'
import { answering, serially } from './handlers.mjs'
import { linesAnswer, reason } from './reply.mjs'
import { STATUSES_ON, sweepPlan } from './statuses.mjs'

const SWEEP_FILE = 'board-sweep.json'
const SWEEP_MS = Number(process.env.PROJECT_BOARD_SWEEP_MS) || 24 * 3_600_000

async function sweepBoard({ dryRun } = {}) {
  const { add, done } = await sweepPlan()
  if (dryRun || (!add.length && !done.length)) {
    const lines = [...add.map((e) => `${e.item} not on the board: add as ${e.status}`), ...done.map((e) => `${e.item} closed: move to ${e.status}`)]
    const summary = !add.length && !done.length ? 'The board is in step: no open issue is missing from it, and every closed issue and merged pull request on it is Done.' : `${add.length} open issue(s) to add and ${done.length} closed item(s) to move to Done (dry run, nothing written).`
    return linesAnswer(summary, [['items', '', lines]], { ok: true, add: add.length, done: done.length })
  }
  return setItemFields({ items: [...add, ...done] })
}

let nextAt = null
let sweeping = false

export async function sweepWhenDue(at) {
  if (!STATUSES_ON || sweeping || (nextAt !== null && at < nextAt)) return
  sweeping = true
  try {
    const last = Date.parse((await centralu.readJson(SWEEP_FILE, null))?.at ?? '')
    if (Number.isFinite(last) && at < last + SWEEP_MS) {
      nextAt = last + SWEEP_MS
      return
    }
    nextAt = at + SWEEP_MS
    await centralu.writeJson(SWEEP_FILE, { at: new Date(at).toISOString() })
    if (!Number.isFinite(last)) return
    const r = await serially(sweepBoard)()
    console.error(`[project-board] the daily board sweep: ${r.content[0].text.split('\n')[0]}`)
  } catch (e) {
    console.error(`[project-board] the daily board sweep failed: ${reason(e)}`)
  } finally {
    sweeping = false
  }
}

export const tools = {
  sweep_board: {
    config: {
      title: 'Bring the board in step with the issues',
      description:
        "Put the repository's open issues missing from the project board on it as Ready (Needs decision with the proposal label), and move closed issues and merged pull requests still on the board to Done. Answers one line per item. dryRun lists them without writing.",
      inputSchema: z.object({ dryRun: z.boolean().optional().describe('List what would change without writing') }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      _meta: { 'centralu/risk': 'routine' },
    },
    handler: serially(answering(sweepBoard)),
  },
}
