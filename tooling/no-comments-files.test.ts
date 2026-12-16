import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { commentSpans, scanRepository, stripComments } from './no-comments-files.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const texts = (path: string, text: string) => commentSpans(path, text).map((s) => text.slice(s.from, s.to))

describe('no comments in Rust, CSS, shell or YAML', () => {
  it('finds no comment in the repository', () => {
    const found = scanRepository(ROOT)
    expect(found, `comments (say it with a name, or a test that fails without the handling; \`pnpm exec tsx tooling/no-comments-files.ts --fix <files>\` takes them out):\n${found.join('\n')}\n`).toEqual([])
  })

  it('finds Rust line, doc and nested block comments, and none inside strings, raw strings or char literals', () => {
    const rust = [
      '//! crate doc',
      '/// item doc',
      'fn f<\'a>(x: &\'a str) -> char { // trailing',
      '    let s = "not // a comment /* either */";',
      '    let r = r#"raw "// still" a string"#;',
      "    let b = br\"bytes //\"; let q = '\"'; let e = '\\'';",
      '    /* outer /* inner */ still outer */',
      "    let c = '/'; let slash = '\\\\'; let url = \"http://x\"; // after an escaped char",
      "    let n = b'\\\\'; let m = \"b // a\";",
      '    x.chars().next().unwrap_or(c)',
      '}',
    ].join('\n')
    expect(texts('a.rs', rust)).toEqual(['//! crate doc', '/// item doc', '// trailing', '/* outer /* inner */ still outer */', '// after an escaped char'])
  })

  it('finds CSS comments, and none inside strings or an unquoted url()', () => {
    const css = "@source '../**/*.{ts,tsx}';\n/* a rule */\na { background: url(http://x/*y*/z.png); content: \"/* no */\"; } /* end */\n"
    expect(texts('a.css', css)).toEqual(['/* a rule */', '/* end */'])
  })

  it('finds shell comments at a word start, and none in a shebang, quotes, $#, ${#x} or a heredoc', () => {
    const sh = [
      '#!/usr/bin/env bash',
      '# whole line',
      'echo "a # b" \'c # d\' $# ${#names[@]} x#y # trailing',
      'cat <<EOF',
      '# kept: heredoc body',
      'EOF',
      'cat <<-\'END\'',
      '\t# also body',
      '\tEND',
      'echo done',
    ].join('\n')
    expect(texts('a.sh', sh)).toEqual(['# whole line', '# trailing'])
  })

  it('reads a shell substitution inside double quotes, every heredoc form and arithmetic as the shell does', () => {
    const sh = [
      'echo "$(grep "^ #" f)" # one',
      'x="$(cmd "a #b")" y=`echo "#"` z=$((1 << 2)) # two',
      'cat <<\\EOF',
      '# body',
      'EOF',
      "cat <<'END-X'",
      '# body',
      'END-X',
      'echo done # three',
    ].join('\n')
    expect(texts('a.sh', sh)).toEqual(['# one', '# two', '# three'])
    const yml = ['steps:', '  - run: |', '      cat <<EOF', '      # body', '      EOF', '      echo x # four'].join('\n')
    expect(texts('a.yml', yml)).toEqual(['# four'])
  })

  it('keeps two Rust tokens apart where an inline block comment stood between them', () => {
    expect(stripComments('a.rs', 'let x = a/* c */b;\nlet y = (/* d */1);\n')).toBe('let x = a b;\nlet y = (1);\n')
  })

  it('finds YAML comments, the shell comments inside a run block, and none in quoted scalars or other block scalars', () => {
    const yml = [
      '# top',
      'name: "a # b"',
      'jobs:',
      '  x:',
      '    steps:',
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
      '      - run: | # header',
      '          echo "# not" # shell',
      '          # shell line',
      '      - with:',
      '          body: |',
      '            # a heading, not a comment',
    ].join('\n')
    expect(texts('a.yml', yml)).toEqual(['# top', '# v7.0.1', '# header', '# shell', '# shell line'])
  })

  it('takes a comment out with its line, keeps code on a line with a trailing one, and leaves no blank lines doubled', () => {
    const rust = ['//! doc', '', 'use x;', '', '// lone', '', 'fn a() {} // trailing', '/// doc', '/// more', 'fn b() {}', ''].join('\n')
    expect(stripComments('a.rs', rust)).toBe(['use x;', '', 'fn a() {}', 'fn b() {}', ''].join('\n'))
    expect(stripComments('a.rs', '//! one\n//!\n\n//! two\n\nuse x;\n')).toBe('use x;\n')
    expect(stripComments('a.sh', '#!/bin/sh\n# c\nset -e # why\n')).toBe('#!/bin/sh\nset -e\n')
    expect(stripComments('a.yml', 'a: 1 # c\n# d\nb: 2\n')).toBe('a: 1\nb: 2\n')
  })
})
