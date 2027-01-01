import type { z } from 'zod'
import { appMethods } from './commands/methods/apps.js'
import { hostMethods } from './commands/methods/host.js'
import { mailMethods } from './commands/methods/mail.js'
import { assistantMethods } from './commands/methods/assistant.js'
import { projectMethods } from './commands/methods/projects.js'
import { sessionMethods } from './commands/methods/sessions.js'
import { reportsMethods } from './commands/methods/reports.js'
import { schedulesMethods } from './commands/methods/schedules.js'
import { settingsMethods } from './commands/methods/settings.js'
import { terminalMethods } from './commands/methods/terminal.js'

export * from './commands/sessions.js'
export * from './commands/projects.js'
export * from './commands/files.js'
export * from './commands/session-params.js'

export const RpcMethods = {
  ...sessionMethods,
  ...assistantMethods,
  ...projectMethods,
  ...terminalMethods,
  ...appMethods,
  ...hostMethods,
  ...mailMethods,
  ...settingsMethods,
  ...reportsMethods,
  ...schedulesMethods,
} as const

export type RpcMethodName = keyof typeof RpcMethods

export type RpcParams<M extends RpcMethodName> = z.input<(typeof RpcMethods)[M]['params']>

export type RpcResult<M extends RpcMethodName> = z.output<(typeof RpcMethods)[M]['result']>
