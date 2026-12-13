import { realOs } from '../os/real.js'

export type ReadText = (path: string) => Promise<string>

export const readSettingsText: ReadText = (path) => realOs().files.promises.readFile(path, 'utf8')
