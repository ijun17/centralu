import { z } from 'zod'
import { MachineId } from '../machines.js'

export const machineField = { machine: z.string().nullable().optional() }

export const machineParam = { machine: MachineId.optional() }
