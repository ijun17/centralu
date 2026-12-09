/**
 * The head of every word Centralu itself gives an agent (design §0A): a fact Centralu checked, which needs no reply. What another
 * party wrote is quoted under its own head instead (tools/mail-tool.ts)
 */
export const notice = (text: string): string => `[Centralu] Notice: ${text}`
