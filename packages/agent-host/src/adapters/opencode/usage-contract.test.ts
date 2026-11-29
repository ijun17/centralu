import { describe, expect, it } from 'vitest'
import { OAUTH } from './sign-ins.js'
import { AUTH_ENTRIES, missingFromBinary, OPENCODE_AUTH_FILE, OPENCODE_USAGE_CONTRACT } from './usage-contract.js'

/** What opencode 1.19.4's binary carries, cut from its bundled code (minified names as found) */
const BUNDLE_1_19_4 = [
  'var m=ee.homedir(),{env:d}=process,D=d.XDG_DATA_HOME||(m?I.join(m,".local","share"):void 0),O=d.XDG_CONFIG_HOME',
  'var M="opencode",j=f.join(D,M),L=f.join(F,M),me=f.join(O,M),J=f.join(A,M),fe=f.join(X.tmpdir(),M),le={get home(){return process.env.OPENCODE_TEST_HOME??X.homedir()},data:j,bin:f.join(L,"bin")',
  'var Zm="opencode-oauth-dummy-key",Bn=ho.join(Ae.data,"auth.json")',
  'class Ct extends Fe("OAuth")({type:U("oauth"),refresh:o,access:o,expires:_e,accountId:c(o),enterpriseUrl:c(o)}){}',
  'anthropic:e.make("anthropic"),openai:e.make("openai"),google:e.make("google"),githubCopilot:e.make("github-copilot")',
].join(';')

describe("the drift contract of OpenCode's provider limits (#2462)", () => {
  it("finds every pattern in what 1.19.4's binary carries", () => {
    expect(missingFromBinary(BUNDLE_1_19_4)).toEqual([])
  })

  it('names what the binary no longer carries', () => {
    expect(missingFromBinary(BUNDLE_1_19_4.replace('"auth.json"', '"auth.db"'))).toEqual([OPENCODE_USAGE_CONTRACT.file[2].source])
    expect(missingFromBinary(BUNDLE_1_19_4.replace('accountId', 'account'))).toEqual([OPENCODE_USAGE_CONTRACT.oauth[0].source])
    // The data folder moved off xdg-basedir's
    expect(missingFromBinary(BUNDLE_1_19_4.replace('data:j,', 'data:L,'))).toEqual([OPENCODE_USAGE_CONTRACT.file[1].source])
    expect(missingFromBinary('')).toHaveLength(Object.values(OPENCODE_USAGE_CONTRACT).flat().length)
  })

  it('names the folder and file the reader opens', () => {
    const [folder, file] = OPENCODE_AUTH_FILE
    expect(OPENCODE_USAGE_CONTRACT.file[1].source).toContain(`"${folder}"`)
    expect(OPENCODE_USAGE_CONTRACT.file[2].source).toContain(`"${file.replace('.', '\\.')}"`)
  })

  it('names every field the reader takes of an entry, so a renamed one fails the drift check first', () => {
    for (const key of Object.keys(OAUTH.shape)) expect(OPENCODE_USAGE_CONTRACT.oauth[0].source).toContain(`${key}:`)
  })

  it('names the entries the reader takes, under the ids OpenCode keys them by', () => {
    const entries = OPENCODE_USAGE_CONTRACT.entries.map((p) => p.source).join(' ')
    for (const id of Object.values(AUTH_ENTRIES)) expect(entries).toContain(`\\("${id}"\\)`)
  })
})
