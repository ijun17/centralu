import type { ReactNode } from 'react'

/** A page of the gallery: its anchor, its name in the contents, and what it draws */
export type GalleryPage<P> = { id: string; title: string; Page: (props: P) => ReactNode }

export type NavGroup = { title: string; pages: readonly { id: string; title: string }[] }

/** The contents down the left: every page by group, each a link to its anchor */
export function Nav({ groups }: { groups: readonly NavGroup[] }) {
  return (
    <nav aria-label="Contents" className="w-52 shrink-0 overflow-y-auto border-r border-line-chrome bg-surface-side px-3 py-4">
      <p className="px-2 pb-3 text-sm font-semibold tracking-tight">Centralu design</p>
      {groups.map((group) => (
        <section key={group.title} className="pb-3">
          <h2 className="px-2 pb-1 text-2xs uppercase tracking-caps text-ink-faint">{group.title}</h2>
          <ul>
            {group.pages.map((page) => (
              <li key={page.id}>
                <a href={`#${page.id}`} className="block rounded-md px-2 py-1 text-sm text-ink-muted hover:bg-surface-hover hover:text-ink">
                  {page.title}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  )
}
