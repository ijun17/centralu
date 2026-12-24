import { errorMessage } from '@cc/protocol'
import { errnoCode } from '../../os/errors.js'
import { realOs } from '../../os/real.js'

export function worktreeFolderState(path: string): 'present' | 'gone' | { unreachable: string } {
  try {
    realOs().files.lstatSync(path)
    return 'present'
  } catch (e) {
    const code = errnoCode(e)
    if (code !== 'ENOENT') return { unreachable: `${code ?? 'error'}: ${errorMessage(e)}` }
  }
  const parent = realOs().paths.path.dirname(path)
  try {
    if (realOs().files.statSync(parent).isDirectory()) return 'gone'
    return { unreachable: `${parent} is not a folder` }
  } catch (e) {
    return { unreachable: `${parent} cannot be read (${errnoCode(e) ?? 'error'}), so the folder may be on a volume that is not mounted` }
  }
}
