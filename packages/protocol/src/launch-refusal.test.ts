import { describe, expect, it } from 'vitest'
import { AdapterCapabilities, launchRefusal } from './entities.js'

const base = AdapterCapabilities.parse({
  approvals: true,
  contextUsage: 'none',
  resume: true,
  autoTitle: true,
})
const limited = {
  ...base,
  keepsRepoFilesOut: false,
  roleText: false,
}
const ordinary = { projectTrusted: true }

describe('launchRefusal', () => {
  it('lets a tool that declares no limits run anything, as Claude and Codex always have', () => {
    expect(
      launchRefusal(base, 'Codex', { noSettingFiles: true, roleText: true }),
    ).toBeNull()
  })

  it('lets a limited tool run an ordinary session in a trusted project', () => {
    expect(launchRefusal(limited, 'Cursor', ordinary)).toBeNull()
  })

  it('refuses an untrusted project when the tool cannot keep the repository files out', () => {
    expect(
      launchRefusal(limited, 'Cursor', {
        ...ordinary,
        projectTrusted: false,
      }),
    ).toMatch(/Cursor.*trusted/)
    expect(
      launchRefusal(limited, 'Cursor', {}),
    ).toMatch(/trusted/)
  })

  it('refuses a session given role text or reading no setting files when the tool takes no role text', () => {
    const caps = limited
    expect(launchRefusal(caps, 'Cursor', { ...ordinary, roleText: true })).toMatch(/Cursor.*Assistant/)
    expect(launchRefusal(caps, 'Cursor', { ...ordinary, noSettingFiles: true })).toMatch(
      /Cursor.*Assistant/,
    )
  })
})
