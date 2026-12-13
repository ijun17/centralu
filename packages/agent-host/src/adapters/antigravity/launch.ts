import { agyProgram, type AgyHome, type BrowserFolder } from './agent-files.js'
import type { AgyArchive } from './release.js'

function agyEnv(home: AgyHome, folder: Pick<BrowserFolder, 'browser' | 'temp'>): Record<string, string> {
  const temp: Record<string, string> = folder.temp ? { TMP: folder.temp, TEMP: folder.temp, TMPDIR: folder.temp } : {}
  return { GEMINI_HOME: home.geminiHome, BROWSER: folder.browser, ...temp }
}

export function agyLaunch(home: AgyHome, archive: AgyArchive, folder: Pick<BrowserFolder, 'browser' | 'temp'>): { command: string; args: string[]; env: Record<string, string> } {
  return { command: agyProgram(home, archive), args: [...archive.args], env: agyEnv(home, folder) }
}
