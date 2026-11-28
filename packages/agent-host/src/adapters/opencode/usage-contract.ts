/**
 * What reading OpenCode's provider limits depends on in the installed binary (#2462; docs/agent-host/adapters/vendor-drift-checks.md),
 * as its bundled code spells it, read in 1.19.4. Its names are minified, so each is a pattern with the short names left open.
 * The limits' addresses are not in the binary (OpenCode never asks them), so only the sign-ins file is watched
 */

/** The sign-ins file under the data folder (`os.ts` `xdgDataFile`) */
export const OPENCODE_AUTH_FILE = ['opencode', 'auth.json'] as const

/** The entries of the sign-ins file whose limits are read: OpenCode's provider ids */
export const AUTH_ENTRIES = { openai: 'openai', githubCopilot: 'github-copilot' } as const

export const OPENCODE_USAGE_CONTRACT = {
  /** Where the file is (`OPENCODE_AUTH_FILE`): xdg-basedir's data folder, OpenCode's own under it, the file in that */
  file: [
    /\w+\.XDG_DATA_HOME\|\|\(\w+\?\w+\.join\(\w+,"\.local","share"\)/,
    /var (\w+)="opencode",(\w+)=\w+\.join\(\w+,\1\)[^;]{0,200}\bdata:\2,/,
    /\.join\(\w+\.data,"auth\.json"\)/,
  ],
  /** The provider ids the entries are keyed by */
  entries: [/openai:\w+\.make\("openai"\)/, /githubCopilot:\w+\.make\("github-copilot"\)/],
  /** The OAuth entry's fields, in its class's order: the ones `sign-ins.ts` reads are all here */
  oauth: [/\("OAuth"\)\(\{type:\w+\("oauth"\),refresh:\w+,access:\w+,expires:\w+,accountId:\w+\(\w+\),enterpriseUrl:\w+\(\w+\)/],
} as const

/** The contract's patterns the binary's text does not match, by their source */
export function missingFromBinary(text: string): string[] {
  return Object.values(OPENCODE_USAGE_CONTRACT)
    .flat()
    .filter((p) => !p.test(text))
    .map((p) => p.source)
}
