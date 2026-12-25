import { z } from 'zod'
import { readJson } from '../../kernel/json.js'
import { HOUR_MS } from '../../kernel/time-constants.js'

export type ThenStage = 'asked' | 'sent' | 'compacted' | 'refused' | 'sending'
export type NextStep = { id: string; then: string }
export type StoredThen = NextStep & { stage: ThenStage; focusAside: string | null; ahead: boolean; why: string | null; at: number }

export type ThenKeep = {
  read(sessionId: string): StoredThen | null
  write(sessionId: string, record: StoredThen): void
  clear(sessionId: string): void
  claim(sessionId: string): boolean
  cycle(sessionId: string, at: number): number
  notes(sessionId: string): string[]
  writeNotes(sessionId: string, notes: string[]): void
}

export type ThenSettings = {
  appSetting(key: string): string | null
  setAppSetting(key: string, value: string): void
  deleteAppSetting(key: string): void
  updateAppSetting(key: string, next: (current: string | null) => string): void
}

const thenKey = (id: string) => `compact_then:${id}`
const notesKey = (id: string) => `compact_notes:${id}`
const cyclesKey = (id: string) => `compact_cycles:${id}`

const Stored = z.object({
  stage: z.enum(['asked', 'sent', 'compacted', 'refused', 'sending']),
  id: z.string().catch(''),
  then: z.string(),
  focusAside: z.string().nullable().catch(null),
  ahead: z.boolean().catch(false),
  why: z.string().nullable().catch(null),
  at: z.number().catch(0),
})
const Notes = z.array(z.string())
const Times = z.array(z.number())

const readStep = (raw: string | null) => readJson(raw, Stored.nullable(), null)

export function settingThenKeep(settings: ThenSettings): ThenKeep {
  return {
    read: (id) => readStep(settings.appSetting(thenKey(id))),
    write: (id, record) => settings.setAppSetting(thenKey(id), JSON.stringify(record)),
    clear: (id) => settings.deleteAppSetting(thenKey(id)),
    claim(id) {
      let won = false
      settings.updateAppSetting(thenKey(id), (current) => {
        const record = readStep(current)
        if (record?.stage !== 'compacted' && record?.stage !== 'refused') return current ?? ''
        won = true
        return JSON.stringify({ ...record, stage: 'sending' })
      })
      if (!won && settings.appSetting(thenKey(id)) === '') settings.deleteAppSetting(thenKey(id))
      return won
    },
    cycle(id, at) {
      let count = 0
      settings.updateAppSetting(cyclesKey(id), (current) => {
        const times = [...readJson(current, Times, []).filter((t) => t > at - HOUR_MS && t <= at), at]
        count = times.length
        return JSON.stringify(times)
      })
      return count
    },
    notes: (id) => readJson(settings.appSetting(notesKey(id)), Notes, []),
    writeNotes(id, notes) {
      if (notes.length === 0) settings.deleteAppSetting(notesKey(id))
      else settings.setAppSetting(notesKey(id), JSON.stringify(notes))
    },
  }
}
