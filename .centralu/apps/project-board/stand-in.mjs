import { evaluateChecks, ranTier, SAME_TREE_NOTE, standsForTree } from './ci.mjs'
import { CI } from './config.mjs'
import { checkRunNotes, readWorkflowChecks, workflowRun } from './github.mjs'

export async function runEvidence({ repo, required, alsoReported, at, filter }) {
  const { reported, runs } = await readWorkflowChecks(repo, at, { workflows: CI.workflows, ...filter })
  const checks = evaluateChecks({ required, reported, alsoReported })
  return { reported, runs, checks }
}

export async function standIn({ repo, tree, reported, required, alsoReported, passed = () => true }) {
  let refused = null
  for (const check of reported.filter((c) => c.name === 'changes')) {
    const id = (await checkRunNotes(repo, check.id)).map((n) => SAME_TREE_NOTE.exec(n)?.[1]).find(Boolean)
    if (!id) continue
    const run = await workflowRun(repo, id)
    if (!standsForTree(run, { repo, tree, workflows: CI.workflows })) {
      refused = { id, refused: 'it is not a successful manual run of this workflow on that tree' }
      continue
    }
    const evidence = await runEvidence({ repo, required, alsoReported, at: run.head_sha, filter: { event: 'workflow_dispatch', branch: run.head_branch, runId: run.id } })
    const full = evidence.checks.verdict === 'green' && ranTier(evidence.checks, CI.fullTier) === 'full'
    if (full && passed(evidence.checks))
      return { id: run.id, branch: run.head_branch, sha: run.head_sha, url: run.html_url ?? null, createdAt: run.created_at ?? null, evidence }
    refused = { id, refused: full ? 'a check ci.quickChecks names did not pass in it' : 'its full tier did not pass' }
  }
  return refused
}
