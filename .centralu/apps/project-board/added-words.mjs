import { git } from './git.mjs'
import { privateWordHits } from './rules.mjs'
import { privateWords } from './words-tools.mjs'

const GENERATED = 'pnpm-lock.yaml'

function addedBlocks(diff) {
  const blocks = []
  let file = ''
  let block = null
  for (const text of diff.split('\n')) {
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text)
    if (text.startsWith('diff --git ')) block = null
    else if (hunk) blocks.push((block = { file, from: Number(hunk[1]), lines: [] }))
    else if (!block && text.startsWith('+++ ')) file = text.slice('+++ b/'.length).trimEnd()
    else if (block && text.startsWith('+')) block.lines.push(text.slice(1))
  }
  return blocks
}

function placesIn({ file, from, lines }, words) {
  return privateWordHits(lines.join('\n'), words).flatMap((word) => {
    const at = lines.flatMap((text, i) => (privateWordHits(text, [word]).length ? [from + i] : []))
    return (at.length ? at : [`${from} (over a line break)`]).map((line) => `${file}:${line}: "${word}"`)
  })
}

export async function addedWords(branch, commits) {
  const words = await privateWords()
  if (!words.length) return null
  const { dir, main, head } = await commits()
  const diff = (...options) => git(dir, ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--find-renames', ...options, `${main}...${head}`, '--', ':(top)', `:(top,exclude)${GENERATED}`])
  const paths = (await diff('--name-only', '-z', '--diff-filter=AR')).split('\0').filter(Boolean)
  const blocks = addedBlocks(await diff('--unified=0', '--inter-hunk-context=0', '--src-prefix=a/', '--dst-prefix=b/'))
  return {
    head,
    places: [...paths.flatMap((p) => privateWordHits(p, words).map((w) => `${p} (its path): "${w}"`)), ...blocks.flatMap((b) => placesIn(b, words))],
    text: `${branch} adds words from the private list, and nothing was sent to GitHub. What is pushed shows them already: say it in general terms, push the change as one new commit on a fresh branch from the default branch, and delete the pushed branch that holds them (${branch}, or one its pull request is stacked on). A pull request already open from it keeps its old commits on GitHub even when closed, so close it, open a new one and tell the person. A word that is not private comes off the list (edit_private_words), which is the person's call.`,
  }
}
