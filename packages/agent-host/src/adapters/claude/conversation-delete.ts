import { isUuid } from '../../kernel/uuid.js'
import { isMissing } from '../../os/errors.js'
import { realOs } from '../../os/real.js'
import { settingsEnv } from './api-url.js'
import { claudeConfigDir } from './lsp-plugins.js'

export async function deleteWhereverItIs(externalId: string, notFound: Error): Promise<void> {
  const { files, paths } = realOs()
  const unlessMissing = (e: unknown) => {
    if (!isMissing(e)) throw e
  }
  const config = claudeConfigDir()
  const roots = [config, (await settingsEnv(config)).CLAUDE_CONFIG_DIR].filter((root) => typeof root === 'string')
  if (!isUuid(externalId) || !roots.every((root) => paths.path.isAbsolute(root))) throw notFound
  for (const projects of roots.map((root) => paths.path.join(root, 'projects'))) {
    for (const folder of (await files.promises.readdir(projects).catch(unlessMissing)) ?? []) {
      for (const name of [externalId, `${externalId}.jsonl`]) {
        await files.promises.rm(paths.path.join(projects, folder, name), { recursive: true, force: true }).catch(unlessMissing)
      }
    }
  }
}
