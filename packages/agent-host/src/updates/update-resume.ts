import { errorMessage } from '@cc/protocol'
import { sleepSync } from '../timing.js'
import { held } from '../os/real.js'
import { ENDED_MAX_AGE_MS, readEnded, type Ended } from './update-ended.js'
import { readStopped, type Stopped } from './update-stopped.js'
import type { UpdateResumeFolder } from '../lifecycle/stopped-mark.js'

export type { UpdateResumeFolder } from '../lifecycle/stopped-mark.js'

const MAX_TURNS = 1000
const ID = /^[0-9A-Za-z_.:-]{1,200}$/

export type CutTurn = { id: string; seq: number; woken?: true }

export type UpdateStop = { turns: CutTurn[]; stopped: Stopped[]; ended: Ended; at: number }

export function parseUpdateResume(text: string): UpdateStop | 'torn' | 'other' {
  let o: unknown
  try {
    o = JSON.parse(text)
  } catch {
    return 'torn'
  }
  if (typeof o !== 'object' || o === null || !('v' in o) || o.v !== 1 || !('turns' in o) || !Array.isArray(o.turns)) return 'other'
  const turns: CutTurn[] = []
  const listed: unknown[] = o.turns
  for (const t of listed) {
    if (typeof t !== 'object' || t === null || !('id' in t) || !('seq' in t)) continue
    if (typeof t.id === 'string' && ID.test(t.id) && typeof t.seq === 'number' && Number.isSafeInteger(t.seq) && t.seq >= 0) {
      turns.push({ id: t.id, seq: t.seq, ...('woken' in t && t.woken === true ? { woken: true as const } : {}) })
    }
  }
  const listedStopped: unknown[] = 'stopped' in o && Array.isArray(o.stopped) ? o.stopped : []
  const stopped = listedStopped.map(readStopped).filter((x): x is Stopped => x !== null && ID.test(x.id))
  return { turns: turns.slice(0, MAX_TURNS), stopped: stopped.slice(0, MAX_TURNS), ended: readEnded(o), at: 'at' in o && typeof o.at === 'number' ? o.at : 0 }
}

export function recordUpdateCut(folder: UpdateResumeFolder, cut: readonly CutTurn[], ended: readonly Stopped[] = []): void {
  const turns = cut.filter((t) => ID.test(t.id)).slice(0, MAX_TURNS)
  const stopped = ended.filter((x) => ID.test(x.id)).slice(0, MAX_TURNS)
  if (!turns.length && !stopped.length) return
  try {
    folder.add(listText(turns, stopped))
  } catch (err) {
    console.error(`[agent-host] the turns this update ends could not be listed for the next start (${errorMessage(err)}); they end as a stop's do`)
  }
}

const listText = (turns: readonly CutTurn[], stopped: readonly Stopped[]): string => `${JSON.stringify({ v: 1, turns, stopped })}\n`

export function recordUpdateEnded(folder: UpdateResumeFolder, ended: Ended, now = Date.now()): void {
  if (!ended.terminals.length && !ended.runs.length) return
  try {
    folder.add(`${JSON.stringify({ v: 1, turns: [], stopped: [], at: now, ...ended })}
`)
  } catch (err) {
    console.error(`[agent-host] the terminals and commands this update ends could not be listed for the next start (${errorMessage(err)}); they end as a stop's do`)
  }
}

export class UpdateResumeLists {
  private readonly lists = new Map<string, UpdateStop>()
  private readonly dealt = new Set<string>()

  constructor(
    private readonly folder: UpdateResumeFolder,
    wait: (ms: number) => void = sleepSync,
  ) {
    let names: string[]
    try {
      names = folder.names()
    } catch (err) {
      console.error(`[agent-host] the turns an update ended could not be read (${errorMessage(err)}); none is continued`)
      return
    }
    for (const name of names) {
      let text: string | null
      try {
        text = held(() => folder.read(name), wait, (err) => console.error(`[agent-host] ${name} is held by another process (${errorMessage(err)}); reading it again`))
      } catch (err) {
        console.error(`[agent-host] ${name} could not be read (${errorMessage(err)}); the list is kept for a later start, and the turns it names end as a quit's do`)
        continue
      }
      if (text === null) continue
      const turns = parseUpdateResume(text)
      if (turns === 'other') continue
      if (turns === 'torn') this.removeList(name, 'it is not read, and a later start removes it')
      else if (!turns.turns.length && !turns.stopped.length && !turns.ended.terminals.length && !turns.ended.runs.length) this.removeList(name, 'it names nothing, and a later start removes it')
      else this.lists.set(name, turns)
    }
  }

  ids(): Set<string> {
    return new Set([...this.lists.values()].flatMap((l) => [...l.turns, ...l.stopped]).map((t) => t.id))
  }

  cut(id: string, lastSeq: number, atRest = false): boolean {
    return [...this.lists.values()].some((l) => l.turns.some((t) => t.id === id && t.seq === lastSeq && (!atRest || t.woken === true)))
  }

  takeEnded(now = Date.now()): Ended {
    const taken: Ended = { terminals: [], runs: [] }
    for (const [name, l] of [...this.lists]) {
      if (!l.ended.terminals.length && !l.ended.runs.length) continue
      this.lists.delete(name)
      if (!this.removeList(name, 'it is not used at this start, and a later start tries again')) continue
      if (now - l.at > ENDED_MAX_AGE_MS) {
        console.error(`[agent-host] ${name}: the terminals and commands an update ended are not brought back, the list is too old`)
        continue
      }
      taken.terminals.push(...l.ended.terminals)
      taken.runs.push(...l.ended.runs)
    }
    return taken
  }

  stoppedOf(id: string, lastSeq: number): Stopped | null {
    for (const l of this.lists.values()) {
      const x = l.stopped.find((s) => s.id === id && s.seq === lastSeq)
      if (x) return x
    }
    return null
  }

  done(id: string, strict = false): void {
    this.dealt.add(id)
    for (const [name, l] of [...this.lists]) {
      if (![...l.turns, ...l.stopped].some((t) => t.id === id)) continue
      const turns = l.turns.filter((t) => !this.dealt.has(t.id))
      const stopped = l.stopped.filter((t) => !this.dealt.has(t.id))
      if (!turns.length && !stopped.length && this.removeList(name, 'it is written empty instead')) {
        this.lists.delete(name)
        continue
      }
      try {
        this.folder.replace(name, listText(turns, stopped))
        this.lists.set(name, { ...l, turns, stopped })
      } catch (err) {
        if (!strict) {
          console.error(`[agent-host] ${name} could not be written again without ${id.slice(0, 8)} (${errorMessage(err)}); it still names it, for a later start`)
          continue
        }
        console.error(`[agent-host] ${name} could not be written again without ${id.slice(0, 8)} (${errorMessage(err)}); it goes whole, and the turns it names end as a quit's do`)
        this.lists.delete(name)
        this.removeList(name, `a later start may continue ${id.slice(0, 8)}, which was stopped`)
      }
    }
  }

  private removeList(name: string, then: string): boolean {
    try {
      this.folder.remove(name)
      return true
    } catch (err) {
      console.error(`[agent-host] ${name} could not be removed (${errorMessage(err)}); ${then}`)
      return false
    }
  }
}
