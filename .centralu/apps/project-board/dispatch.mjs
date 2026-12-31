import { dispatchWorkflow, readCommit } from './github.mjs'
import { readBack } from './read-back.mjs'
import { sleep } from './util.mjs'

const SEEN_TRIES = 6
const SEEN_WAIT_MS = Number(process.env.PROJECT_BOARD_QUEUE_SEEN_MS) || 1_000

const fileOf = (workflow) => workflow.split('/').pop()

export async function branchShows(repo, branch, sha) {
  for (let i = 0; i < SEEN_TRIES; i++) {
    if (i) await sleep(SEEN_WAIT_MS)
    if ((await readBack(() => readCommit(repo, branch)))?.sha === sha) return true
  }
  return false
}

export async function dispatchOn(repo, workflows, branch, sha, inputs) {
  await branchShows(repo, branch, sha)
  for (const w of workflows) await dispatchWorkflow(repo, fileOf(w), branch, inputs)
}
