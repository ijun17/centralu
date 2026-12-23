import { useStore } from '../../store/store.js'
import { useShortcut } from '../../app/shortcut.js'
import { Kbd } from '../../components/primitives.jsx'
import { SearchIcon } from '../../components/icons.jsx'

export const SEARCH_ANCHOR = 'data-search-anchor'

export function SearchField() {
  const sc = useShortcut()
  const open = useStore((s) => s.paletteOpen)
  return (
    <button
      className={`flex h-7 w-full min-w-0 items-center gap-2 rounded-field border pl-3 pr-1 text-left text-sm transition-colors hover:border-line-strong hover:text-ink ${
        open ? 'border-line-strong text-ink' : 'border-line text-ink-faint'
      }`}
      onClick={() => useStore.getState().togglePalette(true)}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-testid="search-button"
      {...{ [SEARCH_ANCHOR]: '' }}
      title="Search sessions, projects, mini apps and past conversations"
    >
      <SearchIcon />
      <span className="truncate">Search</span>
      <span className="ml-auto shrink-0 text-2xs [&_.keycap]:rounded-field-key">
        <Kbd>{sc('mod', 'K')}</Kbd>
      </span>
    </button>
  )
}
