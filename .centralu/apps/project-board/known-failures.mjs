import { matchKnownFailure } from './ci.mjs'
import { CI, config } from './config.mjs'
import { readIssueText } from './github.mjs'

export async function readKnownFailures() {
  const { text, state } = await readIssueText(config.repository, CI.knownFailures)
  return { issue: CI.knownFailures, closed: state === 'CLOSED', quote: (failure) => matchKnownFailure(failure, text) }
}

export async function knownFailureQuotes(failures) {
  if (!CI.knownFailures) return { why: 'project.json names no ci.knownFailuresIssue' }
  try {
    const { issue, closed, quote } = await readKnownFailures()
    return { issue, closed, quotes: failures.map(quote) }
  } catch (e) {
    return { why: `#${CI.knownFailures} could not be read: ${String(e?.message ?? e).trim().replace(/\.$/, '')}` }
  }
}
