import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SLOW } from './test-timing.js'
import { root, pr, useBoardApp, runtime, call, gh, writes, patchState } from './project-board-contribute.test-helpers.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 4, 5])
const RAW = 'https://raw.githubusercontent.com/ijun17/centralu'

const OPEN = {
  title: 'feat(ui): show the board in light and dark',
  head: 'feat/looks',
  why: 'Looks.',
  whatChanged: 'The board.',
  verified: 'Tests.',
  situationsChecked: 'n/a',
  usability: 'n/a',
  notExercised: 'Nothing',
  plannedNotBuilt: 'None',
  closes: { none: 'Refs #2901' },
  skipPrePr: 'Images are what these tests are about.',
}

function shot(name: string, bytes: Buffer): string {
  const dir = join(root, 'shots')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), bytes)
  return join(dir, name)
}

type GitWrite = [string, string, string | null, Record<string, unknown>]
const gitWrites = () => (gh.state<{ git?: GitWrite[] }>().git ?? []).map(([method, kind, ref, body]) => ({ method, kind, ref, body }))

describe('screenshots in a pull request and a comment (#2901)', { timeout: 60_000 * SLOW }, () => {
  useBoardApp()

  it('stores the images as one parentless commit under refs/pr-assets/<head> and shows dark beside light at the end of What changed', async () => {
    runtime()
    const images = [
      { path: shot('board-dark.png', PNG), alt: 'The board, dark' },
      { path: shot('board-light.png', PNG), alt: 'The board, light' },
      { path: shot('menu.jpeg', JPEG), alt: 'The [menu] | open\\' },
    ]
    const dry = await call('open_pr', { ...OPEN, images, dryRun: true })
    expect(dry.data.body).toContain(`![The board, dark](${RAW}/not-stored-yet/board-dark.png)`)
    expect(writes()).toEqual([])
    const r = await call('open_pr', { ...OPEN, images })
    expect(r.isError, r.text).toBe(false)
    expect(gitWrites().map(({ method, kind, ref }) => [method, kind, ref])).toEqual([
      ['POST', 'blobs', null],
      ['POST', 'blobs', null],
      ['POST', 'blobs', null],
      ['POST', 'trees', null],
      ['POST', 'commits', null],
      ['POST', 'refs', null],
    ])
    const [blob, , , tree, commit, ref] = gitWrites().map((w) => w.body)
    expect(blob).toEqual({ content: PNG.toString('base64'), encoding: 'base64' })
    expect(tree!.tree).toEqual([
      { path: 'board-dark.png', mode: '100644', type: 'blob', sha: 'b1' },
      { path: 'board-light.png', mode: '100644', type: 'blob', sha: 'b2' },
      { path: 'menu.jpg', mode: '100644', type: 'blob', sha: 'b3' },
    ])
    expect(commit).toEqual({ message: 'Screenshots for feat/looks', tree: 't4', parents: [] })
    expect(ref).toEqual({ ref: 'refs/pr-assets/feat/looks', sha: 'c5' })
    const body = JSON.parse(writes().find((w) => w.args[3] === 'repos/ijun17/centralu/pulls')!.stdin!).body as string
    expect(body.split('## Verified')[0]).toBe(
      [
        '## Why\n\nLooks.\n\n## What changed\n\nThe board.\n\n**Screenshots**\n',
        '| Dark | Light |',
        '| --- | --- |',
        `| ![The board, dark](${RAW}/c5/board-dark.png) | ![The board, light](${RAW}/c5/board-light.png) |`,
        '',
        `![The menu open](${RAW}/c5/menu.jpg)\n\n`,
      ].join('\n'),
    )
  })

  it("adds a comment's images on top of the earlier ones for the same head, so the older links keep working, and keeps an issue's apart", async () => {
    runtime()
    patchState((s) => (s.prs['7'] = pr(7, { headRefName: 'feat/looks' })))
    patchState((s) => (s.refs = { 'refs/pr-assets/feat/looks': 'c0' }))
    const r = await call('comment', { item: 7, body: 'After the fix:', images: [{ path: shot('after.png', PNG), alt: 'After' }] })
    expect(r.isError, r.text).toBe(false)
    const [, , commit, ref] = gitWrites()
    expect(commit!.body.parents).toEqual(['c0'])
    expect(ref).toEqual({ method: 'PATCH', kind: 'refs', ref: 'pr-assets/feat/looks', body: { sha: 'c3', force: false } })
    expect(JSON.parse(writes().at(-1)!.stdin!).body).toBe(`After the fix:\n\n**Screenshots**\n\n![After](${RAW}/c3/after.png)`)
    await call('comment', { item: 113, body: 'Seen here:', images: [{ path: shot('seen.png', PNG), alt: 'Seen' }] })
    expect(gitWrites().at(-1)).toEqual({ method: 'POST', kind: 'refs', ref: null, body: { ref: 'refs/pr-assets/issue-113', sha: 'c7' } })
  })

  it("keeps a fork's pull request under its owner, as open_pr does, and finds its ref again whatever its branch is named", async () => {
    runtime()
    patchState((s) => (s.prs['8'] = pr(8, { headRefName: 'fix#1', isCrossRepository: true, headRepositoryOwner: { login: 'alice' } })))
    for (const n of [1, 2]) await call('comment', { item: 8, body: `Try ${n}:`, images: [{ path: shot(`try-${n}.png`, PNG), alt: 'Try' }] })
    expect(gitWrites().filter((w) => w.kind === 'refs')).toEqual([
      { method: 'POST', kind: 'refs', ref: null, body: { ref: 'refs/pr-assets/alice/fix#1', sha: 'c3' } },
      { method: 'PATCH', kind: 'refs', ref: 'pr-assets/alice/fix%231', body: { sha: 'c7', force: false } },
    ])
  })

  it('refuses, storing and sending nothing, a file that is not a PNG or JPEG, one over 5 MB, one that does not read, and more than 10, with every other problem at once', async () => {
    runtime()
    const text = shot('notes.png', Buffer.from('not an image'))
    const big = shot('big.png', Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024 + 20_000)]))
    const gone = join(root, 'shots', 'gone.png')
    const ok = { path: shot('fine.png', PNG), alt: 'Fine' }
    const images = [ok, { path: text, alt: 'x' }, { path: big, alt: 'x' }, { path: gone, alt: 'x' }, { path: join(root, 'shots'), alt: 'x' }, { path: 'fine.png', alt: 'x' }]
    const refused = await call('open_pr', { ...OPEN, title: 'Show the board', images })
    expect(refused.isError).toBe(true)
    expect(refused.text.split('\n').slice(1)).toEqual([
      expect.stringMatching(/^Title: /),
      `${text} is not a PNG or JPEG file.`,
      `${big} is 5.1 MB, over 5.`,
      `${gone} does not read on this app's machine (ENOENT); images are read where the board runs.`,
      `${join(root, 'shots')} does not read on this app's machine (not a file); images are read where the board runs.`,
      "fine.png does not read on this app's machine (not an absolute path); images are read where the board runs.",
    ])
    const many = await call('open_pr', { ...OPEN, images: Array.from({ length: 11 }, () => ok), dryRun: true })
    expect(many.text).toBe('Not opened: One rule fails; nothing was sent to GitHub.\n11 images, over 10.')
    const comment = await call('comment', { item: 113, body: 'Look.', images: [{ path: text, alt: 'x' }] })
    expect(comment.text).toBe(`Not posted on #113: ${text} is not a PNG or JPEG file.`)
    expect(writes()).toEqual([])
    expect((await call('open_pr', { ...OPEN, images: Array.from({ length: 10 }, () => ok), dryRun: true })).isError).toBe(false)
  })
})
