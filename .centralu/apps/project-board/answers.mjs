import { numberKey } from './util.mjs'

export const ANSWERS_MAX = 300

const keyOf = (a) => numberKey(a.repository, a.number)

export function answerFor(list, repository, number) {
  const key = numberKey(repository, number)
  const mine = list.filter((a) => keyOf(a) === key)
  return mine.find((a) => !a.recordedAt) ?? mine.at(-1) ?? null
}

export const unrecorded = (list) => list.filter((a) => !a.recordedAt)

const trimTo = (list) => {
  if (list.length <= ANSWERS_MAX) return list
  const drop = new Set(list.filter((a) => a.recordedAt).slice(0, list.length - ANSWERS_MAX))
  return list.filter((a) => !drop.has(a))
}

export function saveAnswer(list, { repository, number, title, text, now }) {
  const body = String(text ?? '').trim()
  if (!body) throw new Error('The answer is empty; write it first.')
  const key = numberKey(repository, number)
  const open = list.find((a) => keyOf(a) === key && !a.recordedAt)
  if (open) {
    const answer = { ...open, text: body, title: title ?? open.title, updatedAt: now }
    return { list: list.map((a) => (a === open ? answer : a)), answer, replaced: true }
  }
  const answer = { repository, number: Number(number), title: title ?? null, text: body, savedAt: now, updatedAt: now, recordedAt: null, recordedUrl: null }
  return { list: trimTo([...list, answer]), answer, replaced: false }
}

export function deleteAnswer(list, repository, number) {
  const key = numberKey(repository, number)
  const open = list.find((a) => keyOf(a) === key && !a.recordedAt)
  if (!open) throw new Error(list.some((a) => keyOf(a) === key) ? 'Its answer is recorded on GitHub already; it is not deleted here.' : 'There is no saved answer for it.')
  return { list: list.filter((a) => a !== open), answer: open }
}

export function commentIdOf(url, repository, number) {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)#issuecomment-(\d+)$/i.exec(String(url ?? '').trim())
  if (!m) return { problem: `"${url}" is not the address of a comment on GitHub (https://github.com/owner/name/issues/N#issuecomment-ID).` }
  if (m[1].toLowerCase() !== String(repository).toLowerCase() || Number(m[2]) !== Number(number))
    return { problem: `${url} is a comment on ${m[1]}#${m[2]}, not on ${repository}#${number}.` }
  return { id: m[3] }
}

export function markRecorded(list, repository, number, url, now) {
  const key = numberKey(repository, number)
  const open = list.find((a) => keyOf(a) === key && !a.recordedAt)
  if (!open) throw new Error('There is no answer waiting to be recorded for it.')
  const answer = { ...open, recordedAt: now, recordedUrl: url }
  return { list: list.map((a) => (a === open ? answer : a)), answer }
}
