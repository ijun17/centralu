import type { AriaAttributes, HTMLAttributes, Key, Ref } from 'react'
import type { PAGE_NAMES } from '@cc/protocol/page-names'

type Areas = (typeof PAGE_NAMES)[keyof typeof PAGE_NAMES]
type KeysOf<T> = T extends unknown ? keyof T : never
export type PageName = KeysOf<Areas>
type FactsOf<N extends PageName, A = Areas> = A extends Record<N, readonly (infer F extends string)[]> ? F : never

type Written = { readonly [A in keyof AriaAttributes]: Exclude<AriaAttributes[A], boolean> }
type Plain = Omit<HTMLAttributes<HTMLElement>, keyof AriaAttributes> & Written & { ref?: Ref<HTMLElement>; key?: Key }
export type Facts<N extends PageName> = { readonly [F in FactsOf<N>]?: string | number | boolean | undefined }
export type NamedElements = { [N in PageName]: Omit<Plain, FactsOf<N>> & Facts<N> }

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements extends NamedElements {}
  }
}
