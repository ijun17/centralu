import { methodsOf } from './methods-of.js'
import { addonsParams } from './addons.params.js'
import { addonsResults } from './addons.results.js'

export const addonMethods = methodsOf(addonsParams, addonsResults)
