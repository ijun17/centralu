import type { SessionsModules } from './other-modules.js'

/** For a test whose path reaches no other module: a read throws, so a test that does reach one says so */
export const noModules = (): SessionsModules => {
  throw new Error('this test reaches no other module')
}

/** Some of a module's members, at any depth, each of its real type: a function or a class is given whole */
type Some<T> = T extends (...a: never[]) => unknown ? T : T extends abstract new (...a: never[]) => unknown ? T : T extends object ? { readonly [K in keyof T]?: Some<T[K]> } : T

/** The other modules a test gives (`SessionsDeps.modules`), only the members it names, each checked against its module */
export const modulesOver =
  (given: Some<SessionsModules>): (() => SessionsModules) =>
  () =>
    given as never
