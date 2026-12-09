import { describe, expect, it } from 'vitest'
import { AdapterCapabilities, ASSISTANT_DEMANDS, launchRefusal } from './entities.js'

const base = AdapterCapabilities.parse({
  approvals: true,
  contextUsage: 'none',
  resume: true,
  autoTitle: true,
})
const limited = {
  ...base,
  keepsRepoFilesOut: false,
}
const ordinary = { projectTrusted: true }

describe('launchRefusal', () => {
  it('lets a tool that declares no limits run anything, as Claude and Codex always have', () => {
    expect(
      launchRefusal(base, 'Codex', { noSettingFiles: true }),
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

  it('lets any tool run the Assistant, which reads no setting files, even one that cannot keep a folder\'s files out (#2712)', () => {
    expect(launchRefusal(limited, 'OpenCode', ASSISTANT_DEMANDS)).toBeNull()
    // A role text needs nothing of the tool: one that declares none (an older host's) is not refused for it
    expect(launchRefusal({ ...limited, roleText: false }, 'OpenCode', ASSISTANT_DEMANDS)).toBeNull()
  })
})
