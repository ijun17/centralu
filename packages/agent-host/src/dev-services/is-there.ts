import { realOs } from '../os/real.js'

export const isThere = (path: string): Promise<boolean> =>
  realOs().files.promises.access(path).then(
    () => true,
    () => false,
  )
