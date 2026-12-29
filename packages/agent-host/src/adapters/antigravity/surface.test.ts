import { describe, expect, it } from 'vitest'
import { AGY_SURFACE } from './surface.js'

const HELP = ['  --process-per-session  one per session', '  --status  say whether', '  --json  as JSON']
const commands = (names: string, help: string[]) => AGY_SURFACE.read({ version: '1.6.5', names, help: JSON.stringify(help), initialize: '{}' }).offered.command

describe('what the drift check reads of agy', () => {
  it('names the variable and the flags Centralu uses, and leaves out each one that is gone', () => {
    expect(commands('GEMINI_HOME', HELP)).toEqual(['GEMINI_HOME', 'acp --process-per-session', 'login --status', 'usage --json'])
    expect(commands('', HELP)).toEqual(['acp --process-per-session', 'login --status', 'usage --json'])
    expect(commands('GEMINI_HOME', [HELP[0]!, '  --statuses  other', HELP[2]!])).toEqual(['GEMINI_HOME', 'acp --process-per-session', 'usage --json'])
  })
})
