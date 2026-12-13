import { GitHubError } from './github.mjs'

export const answer = (t, structured, summary = t) => ({ content: [{ type: 'text', text: t }], structuredContent: { summary, ...structured } })

export function linesAnswer(summary, lists, extra = {}) {
  const structured = {}
  const text = [summary]
  for (const [key, heading, lines, inline] of lists) {
    if (!lines.length) continue
    structured[key] = lines
    if (inline) text.push(`${heading} ${lines.join(', ')}.`)
    else text.push(...(heading ? [heading] : []), ...lines)
  }
  return answer(text.join('\n'), { ...structured, ...extra }, summary)
}

export const asError = (a) => ({ isError: true, ...a })

export function failure(e, prefix = '') {
  const message = `${prefix}${reason(e)}`
  return asError(answer(message, { error: { kind: e instanceof GitHubError ? e.kind : 'internal', message } }))
}
export function reason(e) {
  if (e instanceof GitHubError) return e.message
  console.error(e)
  return `Unexpected error: ${e?.message ?? e}`
}

export function viewFailure(e) {
  const f = failure(e)
  return { content: f.content, structuredContent: { ok: false, ...f.structuredContent } }
}
