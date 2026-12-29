import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const FONTS = new URL('../packages/ui/src/assets/fonts/', import.meta.url)
const styles = readFileSync(new URL('../packages/ui/src/styles/index.css', import.meta.url), 'utf8')
const readme = readFileSync(new URL('README.md', FONTS), 'utf8')

const twoFaces = (family: string, weight: number, file: string, restRange: string) => [
  { family, weight, file: `${file}-rest.woff2`, range: restRange },
  { family, weight, file: `${file}-main.woff2`, range: undefined },
]

it('asks the main file of a font first and its rest only for what the main file lacks', () => {
  const faces = [...styles.matchAll(/@font-face \{([^}]+)\}/g)].map(([, rule]) => ({
    family: /font-family: '(.+)'/.exec(rule!)?.[1],
    weight: Number(/font-weight: (\d+)/.exec(rule!)?.[1]),
    file: /fonts\/([^']+)'/.exec(rule!)?.[1],
    range: /unicode-range: (.+);/.exec(rule!)?.[1],
  }))
  expect(faces).toEqual([
    ...twoFaces('Centralu Sans', 400, 'CentraluSans-Regular', 'U+1100-11FF, U+AC00-D7A3'),
    ...twoFaces('Centralu Sans', 500, 'CentraluSans-Medium', 'U+1100-11FF, U+AC00-D7A3'),
    ...twoFaces('Centralu Sans', 600, 'CentraluSans-SemiBold', 'U+1100-11FF, U+AC00-D7A3'),
    ...twoFaces('Centralu Code', 400, 'CentraluCode-Regular', 'U+1100-11FF, U+3000-FFEF'),
  ])
})

it('ships the files scripts/cut-fonts.py made, as the README lists them', () => {
  const listed = [...readme.matchAll(/^\| `(Centralu.+?)` .* `(\w{64})` \|$/gm)].map(([, file, sha256]) => ({ file, sha256 }))
  expect(listed).toHaveLength(8)
  expect(listed.map(({ file }) => ({ file, sha256: createHash('sha256').update(readFileSync(new URL(file!, FONTS))).digest('hex') }))).toEqual(listed)
})
