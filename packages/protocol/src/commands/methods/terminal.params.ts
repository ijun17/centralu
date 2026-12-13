import { z } from 'zod'
import { ProjectId } from '../../entities.js'
import { machineParam } from '../machine-fields.js'

export const terminalParams = {
  'processes.strays': z.object({ ...machineParam }),
  'processes.stop': z.object({ pids: z.array(z.number()), ...machineParam }),
  'terminal.list': z.object({ projectId: ProjectId }),
  'terminal.create': z.object({
    projectId: ProjectId,
    cols: z.number().default(80),
    rows: z.number().default(24),
  }),
  'terminal.close': z.object({ terminalId: z.string() }),
  'terminal.input': z.object({ terminalId: z.string(), data: z.string() }),
  'terminal.resize': z.object({ terminalId: z.string(), cols: z.number(), rows: z.number() }),
  'terminal.restart': z.object({
    terminalId: z.string(),
    cols: z.number().default(80),
    rows: z.number().default(24),
  }),
  'commands.run': z.object({
    projectId: ProjectId,
    command: z.string(),
    cols: z.number().default(100),
    rows: z.number().default(30),
  }),
  'commands.stop': z.object({ projectId: ProjectId, command: z.string() }),
  'commands.state': z.object({ projectId: ProjectId }),
  'commands.log': z.object({ projectId: ProjectId, command: z.string() }),
  'commands.resize': z.object({
    projectId: ProjectId,
    command: z.string(),
    cols: z.number(),
    rows: z.number(),
  }),
} as const
