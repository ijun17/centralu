import { errorMessage } from '@cc/protocol'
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
  const { CLAUDE_CONFIG_DIR: named } = await settingsEnv(config).catch((e: unknown): Record<string, unknown> => {
    if (isMissing(e)) return {}
    throw new Error(`Claude Code's settings in ${config} could not be read: ${errorMessage(e)}`)
  })
  const roots = typeof named === 'string' ? [config, claudeConfigDir({ CLAUDE_CONFIG_DIR: named })] : [config]
  if (!isUuid(externalId) || !roots.every((root) => paths.path.isAbsolute(root))) throw notFound
  for (const projects of roots.map((root) => paths.path.join(root, 'projects'))) {
    for (const folder of (await files.promises.readdir(projects).catch(unlessMissing)) ?? []) {
      for (const name of [externalId, `${externalId}.jsonl`]) {
        await files.promises.rm(paths.path.join(projects, folder, name), { recursive: true, force: true }).catch(unlessMissing)
      }
    }
  }
}
