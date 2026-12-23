export type Module = {
  readonly id: string
  readonly home?: string
  readonly also?: readonly string[]
  readonly files?: readonly string[]
  readonly base?: boolean
  readonly open?: boolean
  readonly testDoor?: readonly string[]
}
export type ModuleMap = {
  readonly modules: readonly Module[]
  readonly byId: ReadonlyMap<string, Module>
  readonly strict: readonly string[]
  readonly blind: readonly string[]
  moduleOf(path: string): string | null
  parentOf(id: string): string | null
  doorOf(id: string, forTests?: boolean): string[]
}
export const HOST: string
export const MODULES: readonly Module[]
export const STRICT: readonly string[]
export const BLIND: readonly string[]
export const MINIAPP_RUNTIME: readonly string[]
export const MINIAPP_CONTRACT: string
export function isHostCode(path: string): boolean
export function isTest(path: string): boolean
export function stemOf(path: string): string
export function foldersOf(m: Module): string[]
export function moduleMap(list: { modules: readonly Module[]; strict?: readonly string[]; blind?: readonly string[] }): ModuleMap
export const MAP: ModuleMap
