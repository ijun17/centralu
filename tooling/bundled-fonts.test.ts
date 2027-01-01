import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const FONTS = new URL('../packages/ui/src/assets/fonts/', import.meta.url)
const styles = readFileSync(new URL('../packages/ui/src/styles/index.css', import.meta.url), 'utf8')
const readme = readFileSync(new URL('README.md', FONTS), 'utf8')

const faces = (family: string, weight: number, file: string, ranges: Record<string, string | undefined>) =>
  Object.entries(ranges).map(([part, range]) => ({ family, weight, file: `${file}-${part}.woff2`, range }))

const SANS = { rest: 'U+1100-11FF, U+AC00-D7A3', main: undefined }
const CODE = { rest: 'U+1100-11FF, U+3000-FFEF', hangul: 'U+1100-11FF, U+AC00-D7A3', main: undefined }

it('asks the main file of a font first and its others only for what the main file lacks', () => {
  const declared = [...styles.matchAll(/@font-face \{([^}]+)\}/g)].map(([, rule]) => ({
    family: /font-family: '(.+)'/.exec(rule!)?.[1],
    weight: Number(/font-weight: (\d+)/.exec(rule!)?.[1]),
    file: /fonts\/([^']+)'/.exec(rule!)?.[1],
    range: /unicode-range: (.+);/.exec(rule!)?.[1],
  }))
  expect(declared).toEqual([
    ...faces('Centralu Sans', 400, 'CentraluSans-Regular', SANS),
    ...faces('Centralu Sans', 500, 'CentraluSans-Medium', SANS),
    ...faces('Centralu Sans', 600, 'CentraluSans-SemiBold', SANS),
    ...faces('Centralu Code', 400, 'CentraluCode-Regular', CODE),
  ])
})

it('ships the files scripts/cut-fonts.py made, as the README lists them', () => {
  const listed = [...readme.matchAll(/^\| `(Centralu.+?)` .* `(\w{64})` \|$/gm)].map(([, file, sha256]) => ({ file, sha256 }))
  expect(listed).toHaveLength(9)
  expect(listed.map(({ file }) => ({ file, sha256: createHash('sha256').update(readFileSync(new URL(file!, FONTS))).digest('hex') }))).toEqual(listed)
})
