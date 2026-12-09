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
    expect(launchRefusal(limited, 'OpenCode', ordinary)).toBeNull()
  })

  it('refuses an untrusted project when the tool cannot keep the repository files out', () => {
    expect(
      launchRefusal(limited, 'OpenCode', {
        ...ordinary,
        projectTrusted: false,
      }),
    ).toMatch(/OpenCode.*trusted/)
    expect(
      launchRefusal(limited, 'OpenCode', {}),
    ).toMatch(/trusted/)
  })

  it('refuses a session given role text or reading no setting files when the tool takes no role text', () => {
    const caps = limited
    expect(launchRefusal(caps, 'OpenCode', { ...ordinary, roleText: true })).toMatch(/OpenCode.*Assistant/)
    expect(launchRefusal(caps, 'OpenCode', { ...ordinary, noSettingFiles: true })).toMatch(
      /OpenCode.*Assistant/,
    )
  })
})
