import { isUuid } from '../../kernel/uuid.js'
import { isMissing } from '../../os/errors.js'
import { realOs } from '../../os/real.js'
import { claudeConfigDir } from './lsp-plugins.js'

export async function deleteWhereverItIs(externalId: string, notFound: Error): Promise<void> {
  if (!isUuid(externalId)) throw notFound
  const { files, paths } = realOs()
  const unlessMissing = (e: unknown) => {
    if (!isMissing(e)) throw e
  }
  const projects = paths.path.join(claudeConfigDir(), 'projects')
  for (const folder of (await files.promises.readdir(projects).catch(unlessMissing)) ?? []) {
    for (const name of [externalId, `${externalId}.jsonl`]) {
      await files.promises.rm(paths.path.join(projects, folder, name), { recursive: true, force: true }).catch(unlessMissing)
    }
  }
}
