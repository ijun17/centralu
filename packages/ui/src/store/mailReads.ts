import { chainRoot } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { mailRefused } from './mailPeeks.js'
import type { AppState, StoreGet } from './state.js'

const showsChain = ({ mail, mailOpen }: AppState, chain: string) =>
  [...(mail?.feed ?? []), ...(mail?.waiting ?? []), ...(mailOpen ? [mailOpen.mail] : [])].some((m) => chainRoot(m) === chain)

async function readShown(platform: Platform, shown: number): Promise<NonNullable<AppState['mail']>> {
  let read = await platform.mail.inbox()
  while (read.older && read.feed.length < shown) {
    const page = await platform.mail.inbox({ before: read.feed.at(-1)?.id })
    read = { ...page, feed: [...read.feed, ...page.feed] }
  }
  return read
}

export function shownReads(get: StoreGet) {
  let listMissed = false
  let openedMissed: string | null = null
  const openedId = () => get().mailOpen?.mail.id

  const opened = async (platform: Platform, id: string) => {
    try {
      const read = await platform.mail.read({ id })
      if (openedMissed === id) openedMissed = null
      return read
    } catch (e) {
      if (openedId() === id) openedMissed = mailRefused(e) ? null : id
      throw e
    }
  }

  return {
    opened,
    upToDate: (chain: string) => !listMissed && openedMissed !== openedId() && !showsChain(get(), chain),
    listShown: () => {
      listMissed = false
    },
    all: async (platform: Platform) => {
      listMissed = true
      const id = openedId()
      const reopened = id === undefined ? null : opened(platform, id).catch(() => null)
      const [mail, again] = await Promise.all([readShown(platform, get().mail?.feed.length ?? 0), reopened])
      return { mail, opened: again }
    },
  }
}
