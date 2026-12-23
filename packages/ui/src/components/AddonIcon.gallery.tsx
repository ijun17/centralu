import { entry } from '../../../../apps/web/src/design/entry.js'
import { AddonIcon } from './AddonIcon.js'
import { AppIcon } from './icons.js'

const DRAWN = {
  'its own image': { icon: { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4EIwESMolGFtFEIAJ2yAhH+Iz4jAAAAAElFTkSuQmCC' } },
  'no image': {},
}

export default entry({
  name: 'AddonIcon',
  file: 'packages/ui/src/components/AddonIcon.tsx',
  rows: { prop: 'addon', values: ['its own image', 'no image'] as const },
  columns: { prop: 'size', values: [12, 13], default: 13 },
  render: ({ row = 'no image', column }) => <AddonIcon addon={DRAWN[row]} size={column} />,
  rules: ['design-system.md §5'],
  do: [{ draw: () => <AddonIcon addon={DRAWN['its own image']} />, why: 'The image the add-on names stands for it everywhere (design-system.md §5)' }],
  dont: [{ draw: () => <AppIcon />, why: 'The generic icon drawn directly for one add-on: its own image is lost' }],
})
