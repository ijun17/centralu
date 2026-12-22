import { useNavShortcut, useShortcut } from '../../app/shortcut.js'
import { Kbd } from '../../components/primitives.jsx'

const SHORTCUTS: [string[], string][] = [
  [['mod', 'I'], 'Waiting'],
  [['mod', '⇧A'], 'Jump to next waiting'],
  [['mod', 'K'], 'Command palette'],
  [['mod', 'B'], 'Sidebar'],
  [['mod', 'alt', 'B'], 'Evidence panel'],
  [['mod', '1~9'], 'Jump to project'],
  [['mod', '⇧1~4'], 'Panel tab (changes · history · files · terminal)'],
  [['y / n / a'], 'Approve · deny · always allow'],
  [['alt', 'a'], 'Always allow (project scope)'],
  [['mod', '⇧Y'], 'Approve, while typing in the composer'],
  [['mod', '⇧D'], 'Deny, while typing in the composer'],
  [['mod', '⇧L'], 'Always allow, while typing in the composer'],
  [['d'], 'Dismiss from inbox'],
  [['j / k'], 'Move in inbox'],
  [['Enter / Esc'], 'Send · close'],
]

export function ShortcutTable() {
  const sc = useShortcut()
  const nav = useNavShortcut()
  return (
    <ul className="divide-y divide-line" data-testid="shortcut-list">
      {SHORTCUTS.map(([keys, label]) => (
        <li key={label} className="flex items-center gap-4 px-4 py-2">
          <span className="min-w-0 flex-1 truncate text-sm text-ink-muted">{label}</span>
          <Kbd>{sc(...keys)}</Kbd>
        </li>
      ))}
      <li className="flex items-center gap-4 px-4 py-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink-muted">Back · forward between screens</span>
        <span className="flex shrink-0 items-center gap-1 text-2xs text-ink-faint">
          <Kbd>{nav(-1)}</Kbd>
          <span aria-hidden>/</span>
          <Kbd>{nav(1)}</Kbd>
        </span>
      </li>
    </ul>
  )
}
