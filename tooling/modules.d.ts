export type Module = {
  readonly id: string
  readonly home?: string
  readonly also?: readonly string[]
  readonly files?: readonly string[]
  readonly base?: boolean
  readonly open?: boolean
  readonly testDoor?: readonly string[]
  readonly builtBy?: readonly string[]
}
export type ModuleMap = {
  readonly modules: readonly Module[]
  readonly byId: ReadonlyMap<string, Module>
  readonly strict: readonly string[]
  readonly blind: readonly Blind[]
  moduleOf(path: string): string | null
  parentOf(id: string): string | null
  doorOf(id: string, forTests?: boolean): string[]
}
export const HOST: string
export const MODULES: readonly Module[]
export const STRICT: readonly string[]
export const BLIND: readonly Blind[]
export function isHostCode(path: string): boolean
export function isTest(path: string): boolean
export function stemOf(path: string): string
export function foldersOf(m: Module): string[]
/** A base module whose reach up is an error: into every module, or only into those `to` names */
export type Blind = string | { readonly id: string; readonly to: readonly string[] }
export function moduleMap(list: { modules: readonly Module[]; strict?: readonly string[]; blind?: readonly Blind[] }): ModuleMap
export const MAP: ModuleMap
