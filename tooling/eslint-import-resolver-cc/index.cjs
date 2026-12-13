const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const PATHS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8')).compilerOptions.paths
const HAS_EXTENSION = /\.(m?[jt]s|[jt]sx|cjs|cts|json|css|svg|png|woff2?)$/

exports.interfaceVersion = 2

const isDirectory = (p) => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

exports.resolve = (source, file) => {
  const alias = PATHS[source]?.[0]
  if (alias) return { found: true, path: path.resolve(ROOT, alias) }
  if (source.startsWith('@cc/')) {
    const parent = Object.keys(PATHS).find((key) => source.startsWith(`${key}/`))
    if (!parent) throw new Error(`${source} (imported in ${file}) is not an alias in tsconfig.json paths, so no layer rule can read it`)
    return { found: true, path: `${path.resolve(ROOT, path.dirname(PATHS[parent][0]), source.slice(parent.length + 1))}.ts` }
  }
  if (!source.startsWith('.')) return { found: false }
  const target = path.resolve(path.dirname(file), source).replace(/\.m?js$/, (ext) => (ext === '.mjs' ? '.mts' : '.ts'))
  if (HAS_EXTENSION.test(target)) return { found: true, path: target }
  return { found: true, path: isDirectory(target) ? path.join(target, 'index.ts') : `${target}.ts` }
}
