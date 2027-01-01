import { methodsOf } from './methods-of.js'
import { schedulesParams } from './schedules.params.js'
import { schedulesResults } from './schedules.results.js'

export const schedulesMethods = methodsOf(schedulesParams, schedulesResults)
