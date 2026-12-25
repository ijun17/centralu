import type { ButtonHTMLAttributes, ComponentPropsWithRef, ElementType, ReactNode } from 'react'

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

export function SurfaceButton({ className = '', ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'>) {
  return <button type="button" className={`block w-full text-left ${className}`.trim()} {...rest} />
}
