import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { canonical } from './pre-pr-worktrees.mjs'

export const relFile = (root, name) => relative(canonical(root), name).split('\\').join('/')

export const testKey = (file, name) => `${file}\0${name}`

export default class StopAtNewPass {
  onInit(vitest) {
    this.vitest = vitest
    this.known = new Set(JSON.parse(readFileSync(process.env.CC_PRE_PR_KNOWN, 'utf8')))
  }

  onTestCaseResult(test) {
    if (test.result().state !== 'passed') return
    if (!this.known.has(testKey(relFile(this.vitest.config.root, test.module.moduleId), test.fullName))) void this.vitest.cancelCurrentRun('a new test passes without the change')
  }
}
