import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { VERBATIM_DIR } from '../found/discovery.js'
import { walkMiniappFolder } from '../found/folder-walk.js'
import { MANIFEST_FILE, parseManifest, type MiniappManifest } from '../rules/manifest.js'

const ID = '{{MINIAPP_ID}}'
const NAME = '{{MINIAPP_NAME}}'
const DESCRIPTION = '{{MINIAPP_DESCRIPTION}}'

const RENAMED: Record<string, string> = { gitattributes: '.gitattributes' }

export type ScaffoldSpec = { id: string; name: string; description: string }

export function scaffoldMiniapp(templateDir: string, dest: string, spec: ScaffoldSpec): MiniappManifest {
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
  const out = (rel: string) => (Object.hasOwn(RENAMED, rel) ? RENAMED[rel]! : rel)
  walkMiniappFolder(from, {
    dir: (rel) => void mkdirSync(join(to, out(rel))),
    file: (rel) => {
      if (rel === MANIFEST_FILE) return
      const buf = readFileSync(join(from, rel))
      const verbatim = rel === VERBATIM_DIR || rel.startsWith(VERBATIM_DIR + '/')
      writeFileSync(join(to, out(rel)), verbatim ? buf : fill(buf.toString('utf8'), extname(rel), spec))
    },
  })
}

function fill(text: string, ext: string, spec: ScaffoldSpec): string {
  const esc = ext === '.html' ? escapeHtml : (s: string) => s
  return text.split(ID).join(spec.id).split(NAME).join(esc(spec.name)).split(DESCRIPTION).join(esc(spec.description))
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}
