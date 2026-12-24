import { randomBytes } from 'node:crypto'
import { MAIL_SECRET_FILE } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { dataRoot } from '../data-dir.js'
import { errnoCode, isMissing } from '../os/errors.js'
import { realOs } from '../os/real.js'

const paths = realOs().paths.path

const secretsFolder = () => paths.join(paths.resolve(dataRoot()), 'secrets')

const isOwnFolder = async (): Promise<boolean> => (await realOs().files.promises.lstat(secretsFolder())).isDirectory()

export async function saveSecret(file: string, value: string): Promise<{ path: string }> {
  const files = realOs().files.promises
  const path = paths.join(secretsFolder(), file)
  const unfinished = paths.join(secretsFolder(), randomBytes(16).toString('hex'))
  try {
    await files.mkdir(secretsFolder(), { recursive: true, mode: 0o700 })
    if (!(await isOwnFolder())) throw Object.assign(new Error('The folder is a link'), { code: 'ENOTDIR' })
    await files.chmod(secretsFolder(), 0o700)
    await files.writeFile(unfinished, value, { mode: 0o600, flag: 'wx' })
    await files.rename(unfinished, path)
  } catch (e) {
    await files.rm(unfinished, { force: true }).catch(() => {})
    throw rpcError(`The secret could not be written to its file (${errnoCode(e) ?? 'unknown'}). Nothing was sent.`, 'refused')
  }
  return { path }
}

export async function sweepSecrets(): Promise<void> {
  const files = realOs().files.promises
  const names = await isOwnFolder()
    .then((own) => (own ? files.readdir(secretsFolder()) : []))
    .catch((e: unknown) => {
      if (isMissing(e)) return []
      throw e
    })
  const kept: string[] = []
  for (const name of names.filter((n) => MAIL_SECRET_FILE.test(n))) {
    const path = paths.join(secretsFolder(), name)
    try {
      const file = await files.lstat(path)
      if (file.isFile() && Math.abs(Date.now() - file.mtimeMs) >= DAY_MS) await files.rm(path, { force: true })
    } catch (e) {
      if (!isMissing(e)) kept.push(errnoCode(e) ?? 'unknown')
    }
  }
  if (kept.length > 0) throw new Error(`${kept.length} secret file(s) older than a day could not be deleted (${kept[0]})`)
}
