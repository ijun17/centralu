import { methodsOf } from './methods-of.js'
import { mailParams } from './mail.params.js'
import { mailResults } from './mail.results.js'

export const mailMethods = methodsOf(mailParams, mailResults)
