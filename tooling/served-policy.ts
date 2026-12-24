import { readFileSync } from 'node:fs'

const TAURI_CONF = new URL('../apps/desktop/src-tauri/tauri.conf.json', import.meta.url)

export function servedPolicy(): string {
  const csp = /"csp": "([^"]+)"/.exec(readFileSync(TAURI_CONF, 'utf8'))?.[1]
  if (!csp) throw new Error('tauri.conf.json has no content policy')
  return csp.replace(/'sha256-[^']+'/g, "'unsafe-inline'")
}
