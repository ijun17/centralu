import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { now as clock } from './clock.mjs'
import { numberKey, writeJsonAtomic } from './util.mjs'

const OPENED_FILE = 'opened-prs.json'
const OPENED_MAX = 300

export function readOpened(dir) {
  try {
    const v = JSON.parse(readFileSync(join(dir, OPENED_FILE), 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

export function noteOpened(dir, { repo, number, notice = null, draft = false, at = new Date(clock()).toISOString() }) {
  if (!notice) return
  const all = readOpened(dir)
  delete all[numberKey(repo, number)]
  all[numberKey(repo, number)] = { notice, draft: draft === true, at }
  writeAll(dir, all)
}

export function noteReadied(dir, repo, number) {
  const all = readOpened(dir)
  const record = all[numberKey(repo, number)]
  if (!record || record.readied === true) return
  all[numberKey(repo, number)] = { ...record, readied: true }
  writeAll(dir, all)
}

const writeAll = (dir, all) => writeJsonAtomic(join(dir, OPENED_FILE), Object.fromEntries(Object.entries(all).slice(-OPENED_MAX)))

export const openedBy = (opened, repo, number) => opened?.[numberKey(repo, number)] ?? null
