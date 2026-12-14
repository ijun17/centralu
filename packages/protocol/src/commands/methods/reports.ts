import { methodsOf } from './methods-of.js'
import { reportsParams } from './reports.params.js'
import { reportsResults } from './reports.results.js'

export const reportsMethods = methodsOf(reportsParams, reportsResults)
