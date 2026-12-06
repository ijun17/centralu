import type { ComponentPropsWithRef, ElementType, ReactNode } from 'react'

/**
 * A raised card (docs/design-system.md §11): what rests on the floor, corner `lg`, a `line` edge on `surface-raised`.
 * `as` picks the element (a form, a list, a span inside text); `className` places it and adds what it holds. `dim`: not
 * available now, the floor showing through.
 */
export function Surface<T extends ElementType = 'div'>({
  as,
  dim = false,
  className = '',
  children,
  ...rest
}: { as?: T; dim?: boolean; className?: string; children?: ReactNode } & Omit<
  ComponentPropsWithRef<T>,
  'as' | 'dim' | 'className' | 'children'
>) {
  const Tag: ElementType = as ?? 'div'
  return (
    <Tag
      className={`rounded-lg border border-line ${dim ? 'bg-surface-raised/40' : 'bg-surface-raised'} ${className}`.trim()}
      {...rest}
    >
      {children}
    </Tag>
  )
}
