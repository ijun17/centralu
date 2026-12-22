import { entry } from '../../../../apps/web/src/design/entry.js'
import { ReportIcon, SidebarIcon } from './icons.js'

const DRAWN = { ReportIcon, SidebarIcon }

export default entry({
  name: 'ReportIcon',
  also: ['SidebarIcon'],
  file: 'packages/ui/src/components/icons.tsx',
  rows: { prop: 'icon', values: ['ReportIcon', 'SidebarIcon'] as const },
  columns: { prop: 'size', values: [15, 18] },
  render: ({ row = 'ReportIcon', column }) => {
    const Icon = DRAWN[row]
    return <Icon size={column} />
  },
  rules: ['design-system.md §5'],
  do: [{ draw: () => <SidebarIcon size={18} />, why: 'The size every icon of the top bar shares (design-system.md §5)' }],
  dont: [{ draw: () => <span className="text-2xs">▤</span>, why: 'A font glyph standing in for an icon (design-system.md §5)' }],
})
