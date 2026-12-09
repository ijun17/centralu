import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { VERBATIM_DIR } from './discovery.js'
import { walkAppFolder } from './folder-walk.js'
import { MANIFEST_FILE, parseManifest, type AppManifest } from './manifest.js'

/**
 * Expands the app template (app-template.ts) into an app folder, as a session copying it does, for tests that need a real
 * app to run. The runtime (`runtime/`) is copied byte for byte.
 */

/** Placeholders where the app name and id are substituted in */
const ID = '{{APP_ID}}'
const NAME = '{{APP_NAME}}'
const DESCRIPTION = '{{APP_DESCRIPTION}}'

/**
 * A file that starts with a dot is kept in the template **without the dot**. The packaged build
 * collects resources through a glob (`resources/host/**`), and whether dotfiles are picked up
 * varies by bundling tool — if one is dropped, the build-artifact marker silently disappears from
 * every app.
 */
const RENAMED: Record<string, string> = { gitattributes: '.gitattributes' }

export type ScaffoldSpec = { id: string; name: string; description: string }

/**
 * Expands the template into `dest` (a folder that does not exist yet) and returns the manifest.
 *
 * The manifest is not produced by text substitution — it is **read, edited, and validated** before
 * being written (`parseManifest` — the same validation discovery reads with). A quote in the name
 * cannot break the JSON, and an app that fails validation stops before its folder is even created.
 */
export function scaffoldApp(templateDir: string, dest: string, spec: ScaffoldSpec): AppManifest {
  const raw = JSON.parse(readFileSync(join(templateDir, MANIFEST_FILE), 'utf8')) as Record<string, unknown>
  const text = JSON.stringify({ ...raw, id: spec.id, name: spec.name, description: spec.description }, null, 2) + '\n'
  const parsed = parseManifest(text)
  if (!parsed.ok) throw new Error(`the template's manifest does not pass with these values: ${parsed.error}`)

  mkdirSync(dest)
  copyTree(templateDir, dest, spec)
  writeFileSync(join(dest, MANIFEST_FILE), text)
  return parsed.manifest
}

function copyTree(from: string, to: string, spec: ScaffoldSpec): void {
  // The same walk as every other reader of an app folder (`walkAppFolder`): a dot-name (`.DS_Store`) or a `node_modules` left in the template never reaches an app
  const out = (rel: string) => (Object.hasOwn(RENAMED, rel) ? RENAMED[rel]! : rel)
  walkAppFolder(from, {
    dir: (rel) => void mkdirSync(join(to, out(rel))),
    file: (rel) => {
      if (rel === MANIFEST_FILE) return
      const buf = readFileSync(join(from, rel))
      const verbatim = rel === VERBATIM_DIR || rel.startsWith(VERBATIM_DIR + '/')
      writeFileSync(join(to, out(rel)), verbatim ? buf : fill(buf.toString('utf8'), extname(rel), spec))
    },
  })
}

/**
 * Placeholder substitution — filtered according to the syntax of where it is inserted. Because of
 * the character rule (#93), an id is safe to insert anywhere. The name and description are text a
 * person wrote, so they are escaped in HTML, and elsewhere (Markdown, a `//` comment in code) they
 * are inserted only as a single line (`normalizeName` already reduces them to one line).
 */
function fill(text: string, ext: string, spec: ScaffoldSpec): string {
  const esc = ext === '.html' ? escapeHtml : (s: string) => s
  return text.split(ID).join(spec.id).split(NAME).join(esc(spec.name)).split(DESCRIPTION).join(esc(spec.description))
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}
