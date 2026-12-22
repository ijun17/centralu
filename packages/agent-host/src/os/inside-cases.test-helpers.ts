import type { OsFamily } from './rules.js'

type InsideCase = { family: OsFamily; root: string; path: string; rel: string | null }

const cases = (family: OsFamily, rows: readonly (readonly [root: string, path: string, rel: string | null])[]): InsideCase[] =>
  rows.map(([root, path, rel]) => ({ family, root, path, rel }))

export const INSIDE_CASES: readonly InsideCase[] = [
  ...cases('posix', [
    ['/a/wt', '/a/wt', ''],
    ['/a/wt', '/a/wt/x', 'x'],
    ['/a/wt/', '/a/wt/x', 'x'],
    ['/a/wt', '/a/wt-old', null],
    ['/a/wt', '/a', null],
    ['/a/wt', '/a/wt/../b', null],
    ['/a/wt', '/a/wt/..cache/x', '..cache/x'],
    ['/a/wt', '/a/wt/..', null],
    ['/a/wt', '/a/WT/x', null],
    ['/', '/etc/hosts', 'etc/hosts'],
  ]),
  ...cases('windows', [
    ['C:\\Work\\Proj', 'c:\\work\\proj\\src\\a.ts', 'src\\a.ts'],
    ['C:\\Work\\Proj', 'C:/Work/Proj/a', 'a'],
    ['C:\\Work\\Proj', 'C:\\Work\\Proj-old', null],
    ['C:\\Work\\Proj', 'C:\\Work', null],
    ['C:\\Work\\Proj', 'C:\\Work\\Proj\\..cache', '..cache'],
    ['C:\\Work\\Proj', 'D:\\Work\\Proj\\a', null],
    ['C:\\Work\\Proj', '\\\\evil\\share\\Proj\\a', null],
    ['\\\\wsl.localhost\\U\\home\\proj', '\\\\wsl.localhost\\U\\home\\proj\\a', 'a'],
    ['\\\\wsl.localhost\\U\\home\\proj', '\\\\wsl.localhost\\U\\home\\proj-old', null],
    ['\\\\wsl.localhost\\U\\home', '\\\\wsl.localhost\\V\\home\\a', null],
    ['D:\\', 'D:\\src\\a.ts', 'src\\a.ts'],
    ['D:\\', 'd:\\', ''],
    ['D:\\', 'C:\\src', null],
    ['C:\\', '\\\\?\\UNC\\server', null],
  ]),
]
