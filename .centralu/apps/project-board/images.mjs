import { readFile, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute } from 'node:path'
import { z } from './runtime/centralu-app-runtime.mjs'
import { storeAssets } from './github.mjs'

const MAX_FILES = 10
const MAX_MB = 5
const MB = 1024 * 1024
const KINDS = [
  { ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
]
const NOT_STORED = 'not-stored-yet'

export const imagesInput = z
  .array(z.object({ path: z.string().min(1), alt: z.string().max(200) }))
  .max(100)
  .optional()
  .describe(
    `PNG or JPEG screenshots (at most ${MAX_FILES}, ${MAX_MB} MB each) on this app's machine, from the e2e screenshots helper (E2E_SCREENSHOTS): no real names, paths or machine names. Stored as one commit under refs/pr-assets/<head> in the repository and shown at the end of What changed; <name>-dark and <name>-light side by side.`,
  )

const unread = (path, why) => `${path} does not read on this app's machine (${why}); images are read where the board runs.`

async function readImage({ path, alt }, taken) {
  if (!isAbsolute(path)) return { problem: unread(path, 'not an absolute path') }
  let bytes
  try {
    const st = await stat(path)
    if (!st.isFile()) return { problem: unread(path, 'not a file') }
    if (st.size > MAX_MB * MB) return { problem: `${path} is ${(Math.ceil((st.size / MB) * 10) / 10).toFixed(1)} MB, over ${MAX_MB}.` }
    bytes = await readFile(path)
  } catch (e) {
    return { problem: unread(path, e?.code ?? e?.message ?? e) }
  }
  const kind = KINDS.find((k) => k.magic.every((b, i) => bytes[i] === b))
  if (!kind) return { problem: `${path} is not a PNG or JPEG file.` }
  const stem = basename(path, extname(path)).replace(/[^\w.-]+/g, '-') || 'image'
  let name = `${stem}.${kind.ext}`
  for (let i = 2; taken.has(name); i++) name = `${stem}-${i}.${kind.ext}`
  taken.add(name)
  return { file: { name, alt: alt.replace(/[[\]|\\\s]+/g, ' ').trim() || stem, bytes } }
}

export async function readImages(images = []) {
  if (images.length > MAX_FILES) return { problems: [`${images.length} images, over ${MAX_FILES}.`], files: [] }
  const taken = new Set()
  const read = []
  for (const image of images) read.push(await readImage(image, taken))
  return { problems: read.flatMap((r) => (r.problem ? [r.problem] : [])), files: read.flatMap((r) => (r.file ? [r.file] : [])) }
}

const stemOf = (f) => f.name.replace(/\.\w+$/, '')

export function imagesMarkdown(repo, files, sha = NOT_STORED) {
  if (!files.length) return ''
  const img = (f) => `![${f.alt}](https://raw.githubusercontent.com/${repo}/${sha}/${f.name})`
  const lightOf = (f) => /-dark$/.test(stemOf(f)) && files.find((g) => stemOf(g) === stemOf(f).replace(/-dark$/, '-light'))
  const pairs = files.filter(lightOf).map((d) => [d, lightOf(d)])
  const paired = new Set(pairs.flat())
  const single = files.filter((f) => !paired.has(f))
  return [
    '**Screenshots**',
    ...(pairs.length ? ['', '| Dark | Light |', '| --- | --- |', ...pairs.map(([d, l]) => `| ${img(d)} | ${img(l)} |`)] : []),
    ...single.flatMap((f) => ['', img(f)]),
  ].join('\n')
}

export const assetsRef = (head) => `pr-assets/${String(head).replace(':', '/')}`

export async function storeImages(repo, head, files) {
  const sha = await storeAssets(repo, assetsRef(head), files, `Screenshots for ${head}`)
  return imagesMarkdown(repo, files, sha)
}

export const withImages = (text, shots) => (shots ? [String(text ?? '').trimEnd(), shots].filter(Boolean).join('\n\n') : text)
