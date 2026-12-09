import { describe, expect, it } from 'vitest'
import { memoryOs } from '../../os/memory.js'
import { recordingAt, replaySpawner } from '../frames/replay.test-helpers.js'
import { GrokAdapter, grokProfile } from './index.js'

const SIGNED_OUT = new URL('../acp/recordings/grok-1.0.106/signed-out.jsonl', import.meta.url)

/**
 * The line reads a sign-in from its file alone (`grokSignedIn`), never its contents, so a stored one Grok no longer takes
 * still reads signed in there. The session's start is what tells: Grok refuses `session/new` with -32000, as the recording
 * of a run with no sign-in holds
 */
describe('a stored Grok sign-in that no longer works', () => {
  it('reads signed in on the line, and the session start refuses it as not signed in, naming grok login', async () => {
    const os = memoryOs({ as: 'posix' })
    os.programs.add('/home/person/.grok/bin/grok', (ctx) => {
      ctx.stdout.write('grok 1.0.106 (f5c6f2a85b5a)\n')
    })
    os.files.writeFileSync('/home/person/.grok/auth.json', '{}')
    const profile = grokProfile({ os })
    expect(await profile.detect()).toMatchObject({ installed: true, loggedIn: true })
    const { spawn, state } = replaySpawner(recordingAt(SIGNED_OUT))
    const adapter = new GrokAdapter({ ...profile, launch: async () => ({ command: 'grok', args: [] }), installedVersion: async () => '1.0.106' }, spawn)
    const refused = await adapter.createSession({ sessionId: 's1', cwd: '/work', permissionPreset: 'ask', projectTrusted: true }, () => {}).then(
      () => null,
      (e: unknown) => e,
    )
    expect(refused).toMatchObject({ code: 'not_logged_in', message: 'Grok Build is not signed in. Run grok login in a terminal.' })
    expect(state.problems).toEqual([])
  })
})
