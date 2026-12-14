import { describe, expect, it } from 'vitest'
import { realOs } from '../../os/real.js'
import { REPORTS_FOLDER, SHARED_PROMPT, sharedPrompt } from './system-prompt.js'

describe('the prompt every session gets', () => {
  it("says where an HTML report goes, in this computer's own reports folder, and to link it", () => {
    expect(sharedPrompt('/home/a/Centralu/reports')).toMatch(
      /anything else\. HTML reports: one self-contained file at \/home\/a\/Centralu\/reports\/<YYYY-MM-DD>-<name>\/index\.html; link it in your reply\.$/,
    )
    const os = realOs()
    expect(REPORTS_FOLDER).toBe(os.paths.path.join(os.env.home, 'Centralu', 'reports'))
    expect(SHARED_PROMPT).toBe(sharedPrompt(REPORTS_FOLDER))
  })
})
