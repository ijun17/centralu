export const SESSIONS_URI = 'centralu://sessions'
export const TRANSCRIPT_TEMPLATE = 'centralu://sessions/{id}/transcript'
export const GIT_TEMPLATE = 'centralu://git/{project}'

export const transcriptUri = (sessionId: string): string => TRANSCRIPT_TEMPLATE.replace('{id}', sessionId)
export const gitUri = (projectId: string): string => GIT_TEMPLATE.replace('{project}', projectId)
