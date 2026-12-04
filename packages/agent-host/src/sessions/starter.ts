import type { SessionInfo } from '@cc/protocol'

type StarterStore = { appSetting(key: string): string | null }

/**
 * Which session started one in another project (#2633), whose `askedBy` names only a same-project starter: what the role
 * table's `acts` reads as its starter, so the session that started it may stop or archive it. An app setting, so an
 * older build leaves it alone; the purge takes it with the session
 */
export const startedByKey = (sessionId: string) => `started_by:${sessionId}`

/** The session that started this one: its same-project parent, else the one that started it in this project from another */
export const starterOf = (store: StarterStore, s: Pick<SessionInfo, 'id' | 'askedBy'>): string | null => s.askedBy ?? store.appSetting(startedByKey(s.id))
