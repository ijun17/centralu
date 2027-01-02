import { create } from 'zustand'
import type { PlacedPart } from '@cc/protocol/page-names'
import { PLACE } from './build.js'
import { factsOfPlaced } from './names.js'

export type PlaceFacts = { session?: string; project?: string; state?: string }
export type Place = { key: number; part: PlacedPart; facts: PlaceFacts; host: HTMLElement; box: HTMLElement }

export const usePlaces = create<{ places: readonly Place[] }>(() => ({ places: [] }))

export const useIsPlaced = (part: PlacedPart): boolean => usePlaces((s) => s.places.some((place) => place.part === part))

let keys = 0

const partOf = (host: Element): PlacedPart => host.getAttribute('part') as PlacedPart
const factsOf = (host: Element): PlaceFacts => Object.fromEntries((factsOfPlaced(partOf(host)) ?? []).flatMap((name) => (host.hasAttribute(name) ? [[name, host.getAttribute(name) ?? '']] : [])))
const same = (a: PlaceFacts, b: PlaceFacts): boolean => a.session === b.session && a.project === b.project && a.state === b.state

function moveInto(host: HTMLElement, box: HTMLElement): void {
  const focused = document.activeElement
  const typing = focused instanceof HTMLElement && box.contains(focused) ? focused : null
  const scrolled = [...box.querySelectorAll('*')].flatMap((el) => (el.scrollTop || el.scrollLeft ? [{ el, top: el.scrollTop, left: el.scrollLeft }] : []))
  host.append(box)
  for (const { el, top, left } of scrolled) el.scrollTo({ top, left, behavior: 'instant' })
  typing?.focus({ preventScroll: true })
}

export function settlePlaces(layers: readonly Element[]): void {
  const { places } = usePlaces.getState()
  const hosts = layers.flatMap((layer) => [...layer.querySelectorAll<HTMLElement>(PLACE)]).filter((host) => host.isConnected)
  const left = new Set(places.filter((place) => !hosts.includes(place.host)))
  const now = hosts.map((host): Place => {
    const facts = factsOf(host)
    const here = places.find((place) => place.host === host)
    if (here) return same(here.facts, facts) ? here : { ...here, facts }
    const part = partOf(host)
    const moved = [...left].find((place) => place.part === part && same(place.facts, facts))
    if (!moved) {
      const box = document.createElement('div')
      box.style.display = 'contents'
      host.append(box)
      return { key: keys++, part, facts, host, box }
    }
    left.delete(moved)
    moveInto(host, moved.box)
    return { ...moved, host }
  })
  if (now.length !== places.length || now.some((place, i) => place !== places[i])) usePlaces.setState({ places: now })
}
