import { errorMessage, type MiniappInfo } from '@cc/protocol'
import type { MiniappEntry } from './miniapp-entry.js'
import { MANIFEST_FILE, MANIFEST_VERSION, miniappIdRefusal, parseManifest } from '../rules/manifest.js'
import type { MiniappRef } from '../rules/ref.js'
import type { MiniappsDeps } from './runtime-types.js'
import { MiniappUnavailableError } from '../rules/unavailable.js'
import { realOs } from '../../os/real.js'

export type FoldersHost = {
  disposed(): boolean
  readonly deps: Pick<MiniappsDeps, 'dataRoot' | 'reservedIds' | 'projects'>
  refresh(): void
  rootEntry(appId: string): MiniappEntry | undefined
  find(ref: MiniappRef): MiniappEntry | undefined
  info(e: MiniappEntry): MiniappInfo
}

export type ServerMiniappSpec = { id: string; name: string; description: string; server: { command: string; args: string[] } }

export type MakeProject = (name: string, fill: (path: string) => void) => Promise<{ id: string; path: string }>

export async function installRootMiniapp(host: FoldersHost, spec: ServerMiniappSpec, makeProject: MakeProject): Promise<MiniappInfo> {
  if (host.disposed()) throw new MiniappUnavailableError('The mini app runtime has shut down')
  const refusal = miniappIdRefusal(spec.id, host.deps.reservedIds)
  if (refusal) throw new MiniappUnavailableError(refusal)
  const text = JSON.stringify(
    {
      manifestVersion: MANIFEST_VERSION,
      id: spec.id,
      name: spec.name,
      version: '1.0.0',
      description: spec.description,
      server: { command: spec.server.command, args: spec.server.args },
    },
    null,
    2,
  )
  const parsed = parseManifest(text)
  if (!parsed.ok) throw new MiniappUnavailableError(`This cannot become a mini app — ${parsed.error}`)

  host.refresh()
  const held = host.rootEntry(spec.id)
  const same =
    held?.manifest?.server.command === spec.server.command &&
    JSON.stringify(held.manifest.server.args) === JSON.stringify(spec.server.args)
  if (held && same) return host.info(held)
  return placeRootMiniapp(host, spec.id, text, makeProject)
}

async function placeRootMiniapp(host: FoldersHost, appId: string, text: string, makeProject: MakeProject): Promise<MiniappInfo> {
  const project = await makeProject(appId, (path) => {
    const { files, paths } = realOs()
    try {
      files.writeFileSync(paths.path.join(path, MANIFEST_FILE), text + '\n')
    } catch (err) {
      throw new MiniappUnavailableError(`Could not write the mini app's manifest in ${path}: ${errorMessage(err)}`)
    }
  })
  host.refresh()
  const made = host.find({ projectId: project.id, appId })
  if (!made) throw new MiniappUnavailableError(`The mini app's manifest was written, but discovery did not find it: ${project.path}`)
  return host.info(made)
}
