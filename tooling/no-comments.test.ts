import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { fileURLToPath } from 'node:url'
import { noComments } from './eslint-no-comments.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const linter = new Linter({ configType: 'flat', cwd: ROOT })
const config: Linter.Config[] = [
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { guard: { rules: { 'no-comments': noComments } } },
    rules: { 'guard/no-comments': 'error' },
  },
]
const fixed = (code: string, file = 'x.ts') => linter.verifyAndFix(code, config, { filename: `${ROOT}/scratch/${file}` }).output

describe('guard/no-comments fixes what it reports, leaving the code as it ran', () => {
  it('takes a comment alone on its lines out with its lines, and a file header with the blank line under it', () => {
    expect(fixed('// one\n// two\n\nimport x from "y"\n/** doc */\nexport const a = x\n')).toBe('import x from "y"\nexport const a = x\n')
  })
  it('takes a trailing comment out with the space before it', () => {
    expect(fixed('const a = 1 // why\nconst b = f(a /* how */, 2)\n')).toBe('const a = 1\nconst b = f(a, 2)\n')
  })
  it('keeps two tokens a comment glued apart from becoming one', () => {
    expect(fixed('const a = b/*x*/+1\n')).toBe('const a = b +1\n')
  })
  it('closes a block that held only a comment', () => {
    expect(fixed('try {\n  f()\n} catch {\n  // nothing to do\n}\n')).toBe('try {\n  f()\n} catch {}\n')
  })
  it('leaves no blank line doubled, or left before a closing brace', () => {
    expect(fixed('const o = {\n  a: 1,\n\n  // b\n\n  b: 2,\n\n  // end\n}\n')).toBe('const o = {\n  a: 1,\n\n  b: 2,\n}\n')
  })
  it('takes a JSX comment out with its braces, and adds no text to the element', () => {
    expect(fixed('const C = () => (\n  <div>\n    {/* a */}\n    <b>{/* b */}x</b>\n  </div>\n)\n', 'x.tsx')).toBe('const C = () => (\n  <div>\n    <b>x</b>\n  </div>\n)\n')
  })
  it('keeps the line break a comment over two lines put between two tokens, so a return still returns nothing', () => {
    expect(fixed('function f() {\n  return /* a\n  b */ 1\n}\n')).toBe('function f() {\n  return\n1\n}\n')
  })
  it('only reports a JSX comment on its own line between two texts, whose removal would join them with a space', () => {
    const code = 'const C = () => (\n  <p>\n    text\n    {/* c */}\n    more\n  </p>\n)\n'
    expect(fixed(code, 'x.tsx')).toBe(code)
    expect(linter.verify(code, config, { filename: `${ROOT}/scratch/x.tsx` })).toHaveLength(1)
  })
  it('keeps a shebang, a triple-slash reference and a Vite ignore', () => {
    const code = '#!/usr/bin/env node\n/// <reference types="vite/client" />\nawait import(/* @vite-ignore */ url)\n'
    expect(fixed(code)).toBe(code)
  })
})
