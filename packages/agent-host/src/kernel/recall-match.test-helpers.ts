import type { RecallMatch } from './linked-sessions.js'

export const matchOf = <T extends Pick<RecallMatch, 'sessionId' | 'seq'>>(hit: T) => ({ sessionId: hit.sessionId, seq: hit.seq, read: () => hit })
