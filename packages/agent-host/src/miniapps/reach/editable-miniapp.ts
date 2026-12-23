import type { MiniappInfo } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import type { MiniappRef } from '../rules/ref.js'

export type MiniappCheckTexts = {
  noAppToCheck: string
  severalToCheck(appIds: readonly string[]): string
  notEditable(given: string): string
}

export type EditableMiniapp = MiniappRef | { refused: string; notEditable?: true }

export function editableMiniapp(all: readonly MiniappInfo[], cwd: string, word: string | undefined, texts: MiniappCheckTexts): EditableMiniapp {
  const editable = all.filter((a) => !a.machine).filter((a) => realOs().paths.inside(cwd, a.dir))
  const given = word?.trim() ?? ''
  const want = given.toLowerCase()
  if (!want) {
    const [one, ...more] = editable
    if (!one) return { refused: texts.noAppToCheck }
    if (more.length) return { refused: texts.severalToCheck(editable.map((a) => a.appId)) }
    return { projectId: one.projectId, appId: one.appId }
  }
  const named = (a: MiniappInfo) => a.appId.toLowerCase() === want || (a.name ?? '').trim().toLowerCase() === want
  const hit = editable.find(named)
  if (hit) return { projectId: hit.projectId, appId: hit.appId }
  return { refused: texts.notEditable(given), notEditable: true }
}
