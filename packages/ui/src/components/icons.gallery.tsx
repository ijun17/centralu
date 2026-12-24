import { entry } from '../../../../apps/web/src/design/entry.js'
import { GridIcon, KeyIcon, ReportIcon, SidebarIcon, TOP_BAR_ICON } from './icons.js'

const DRAWN = { ReportIcon, SidebarIcon, GridIcon, KeyIcon }

export default entry({
  name: 'ReportIcon',
  also: ['SidebarIcon', 'GridIcon', 'KeyIcon'],
  file: 'packages/ui/src/components/icons.tsx',
  rows: { prop: 'icon', values: ['ReportIcon', 'SidebarIcon', 'GridIcon', 'KeyIcon'] as const },
  columns: { prop: 'size', values: [15, TOP_BAR_ICON] },
  render: ({ row = 'ReportIcon', column }) => {
    const Icon = DRAWN[row]
    return <Icon size={column} />
  },
  rules: ['design-system.md §5'],
  do: [{ draw: () => <SidebarIcon size={TOP_BAR_ICON} />, why: 'The size every icon of the top bar shares (design-system.md §5)' }],
  dont: [{ draw: () => <span className="text-2xs">▤</span>, why: 'A font glyph standing in for an icon (design-system.md §5)' }],
})
