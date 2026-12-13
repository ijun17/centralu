import type { SessionsModules } from './other-modules.js'

export const noModules = (): SessionsModules => {
  throw new Error('this test reaches no other module')
}

type Some<T> = T extends (...a: never[]) => unknown ? T : T extends abstract new (...a: never[]) => unknown ? T : T extends object ? { readonly [K in keyof T]?: Some<T[K]> } : T

export const modulesOver =
  (given: Some<SessionsModules>): (() => SessionsModules) =>
  () =>
    given as never
