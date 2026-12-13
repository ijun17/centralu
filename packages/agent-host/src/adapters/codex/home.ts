import { homedir } from 'node:os'
import { join } from 'node:path'

export function codexHome(env: { CODEX_HOME?: string } = process.env, home: string = homedir()): string {
  const custom = env.CODEX_HOME?.trim()
  return custom ? custom : join(home, '.codex')
}
