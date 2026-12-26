import { errorMessage } from '@cc/protocol'
import { isUuid } from '../../kernel/uuid.js'
import { isMissing } from '../../os/errors.js'
import { realOs } from '../../os/real.js'
import { settingsEnv } from './api-url.js'
import { conversationGone } from '../core/tool-process.js'
import { CLAUDE_DESCRIPTOR } from './descriptor.js'
import { claudeConfigDir } from './lsp-plugins.js'

const unlessMissing = (e: unknown) => {
  if (!isMissing(e)) throw e
}

async function conversationFolders(externalId: string, notFound: Error): Promise<string[]> {
  const { files, paths } = realOs()
  const config = claudeConfigDir()
  const { CLAUDE_CONFIG_DIR: named } = await settingsEnv(config).catch((e: unknown): Record<string, unknown> => {
    if (isMissing(e)) return {}
    throw new Error(`Claude Code's settings in ${config} could not be read: ${errorMessage(e)}`)
  })
  const roots = typeof named === 'string' ? [config, claudeConfigDir({ CLAUDE_CONFIG_DIR: named })] : [config]
  if (!isUuid(externalId) || !roots.every((root) => paths.path.isAbsolute(root))) throw notFound
  const projects = roots.map((root) => paths.path.join(root, 'projects'))
  const found = await Promise.all(projects.map(async (at) => ((await files.promises.readdir(at).catch(unlessMissing)) ?? []).map((folder) => paths.path.join(at, folder))))
  return found.flat()
}

export async function deleteWhereverItIs(externalId: string, notFound: Error): Promise<void> {
  const { files, paths } = realOs()
  for (const folder of await conversationFolders(externalId, notFound)) {
    for (const name of [externalId, `${externalId}.jsonl`]) {
      await files.promises.rm(paths.path.join(folder, name), { recursive: true, force: true }).catch(unlessMissing)
    }
  }
}

export async function refuseIfGone(externalId: string): Promise<void> {
  const { files, paths } = realOs()
  const gone = conversationGone(CLAUDE_DESCRIPTOR.label)
  const folders = await conversationFolders(externalId, gone).catch(() => null)
  const looks = folders?.map((folder) => files.promises.access(paths.path.join(folder, `${externalId}.jsonl`)).then(() => true, (e: unknown) => !isMissing(e)))
  if (looks?.length && !(await Promise.all(looks)).includes(true)) throw gone
}
