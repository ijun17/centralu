import { entry } from '../../../../apps/web/src/design/entry.js'
import { MiniappIcon } from './MiniappIcon.js'
import { AppIcon } from './icons.js'

const DRAWN = {
  'its own image': { icon: { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4EIwESMolGFtFEIAJ2yAhH+Iz4jAAAAAElFTkSuQmCC' } },
  'no image': {},
}

export default entry({
  name: 'MiniappIcon',
  file: 'packages/ui/src/components/MiniappIcon.tsx',
  rows: { prop: 'miniapp', values: ['its own image', 'no image'] as const },
  columns: { prop: 'size', values: [12, 13], default: 13 },
  render: ({ row = 'no image', column }) => <MiniappIcon miniapp={DRAWN[row]} size={column} />,
  rules: ['design-system.md §5'],
  do: [{ draw: () => <MiniappIcon miniapp={DRAWN['its own image']} />, why: 'The image the mini app names stands for it everywhere (design-system.md §5)' }],
  dont: [{ draw: () => <AppIcon />, why: 'The generic icon drawn directly for one mini app: its own image is lost' }],
})
